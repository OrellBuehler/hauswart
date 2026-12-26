package paperless

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const minute = 60_000

var scopeConfig = map[string]any{"sharedTagIds": []int64{1}, "receiptTagIds": []int64{2}, "manualTagIds": []int64{3},
	"warrantyFieldId": 7, "warrantyExtendedFieldId": 8}

// world is the adapter registered over an empty database, with a fake Paperless to connect to.
type world struct {
	t     *testing.T
	c     *app.Ctx
	f     *fake
	start int64
	users int
}

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Setenv("NODE_ENV", "test")
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	database := golden.NewDB(t)
	before := db.SetCurrent(database)
	t.Cleanup(func() { db.SetCurrent(before) })
	w := &world{t: t, f: newFake(t), start: time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC).UnixMilli()}
	t.Cleanup(Register())
	t.Cleanup(core.SettleBackground)
	t.Cleanup(forgetTaxonomies)
	w.c = app.New(database.Session(), w.start)
	w.f.tags = []map[string]any{{"id": 1, "name": "Apartment"}, {"id": 2, "name": "Receipt"}, {"id": 3, "name": "Manual"},
		{"id": 4, "name": "Private"}}
	w.f.lists["correspondents"] = []map[string]any{{"id": 20, "name": "Example Shop"}}
	return w
}

func (w *world) at(after int64) *app.Ctx { return app.New(w.c.DB, w.start+after) }

func (w *world) must(err error) {
	w.t.Helper()
	if err != nil {
		w.t.Fatal(err)
	}
}

// connect stores a person's connection to the fake; they are administrators, whose connections may reach 127.0.0.1.
func (w *world) connect(token string, config map[string]any) row.Connection {
	w.t.Helper()
	w.users++
	user, err := db.Insert[row.User](w.c.DB, db.Set{"username": "user" + string(rune('a'+w.users)), "password_hash": "x",
		"role": "admin"})
	w.must(err)
	encrypted, err := secrets.Encrypt(token)
	w.must(err)
	conn, err := db.Insert[row.Connection](w.c.DB, db.Set{"kind": Kind, "user_id": user.ID, "base_url": w.f.URL,
		"token_enc": encrypted, "config_json": config, "enabled": true})
	w.must(err)
	return conn
}

func (w *world) reload(conn row.Connection) row.Connection {
	w.t.Helper()
	got, err := db.Get[row.Connection](w.c.DB, conn.ID)
	w.must(err)
	return *got
}

func (w *world) update(conn row.Connection, set db.Set) row.Connection {
	w.t.Helper()
	_, err := db.Update[row.Connection](w.c.DB, set, "WHERE id = ?", conn.ID)
	w.must(err)
	return w.reload(conn)
}

func (w *world) sync(after int64, conn row.Connection) syncResult {
	w.t.Helper()
	result, err := syncConnection(w.t.Context(), w.at(after), w.reload(conn), false)
	w.must(err)
	return result
}

func (w *world) rows(conn row.Connection) []row.ExternalDocument {
	w.t.Helper()
	rows, err := db.List[row.ExternalDocument](w.c.DB, "WHERE connection_id = ? ORDER BY external_id", conn.ID)
	w.must(err)
	return rows
}

func (w *world) ids(conn row.Connection) []int64 {
	out := []int64{}
	for _, r := range w.rows(conn) {
		out = append(out, r.ExternalID)
	}
	return out
}

func (w *world) asset() row.Asset {
	w.t.Helper()
	asset, err := db.Insert[row.Asset](w.c.DB, db.Set{"kind": "device", "name": "Dishwasher", "slug": "dishwasher",
		"qr_slug": "q1", "warranty_source": "manual"})
	w.must(err)
	return asset
}

func (w *world) link(asset row.Asset, conn row.Connection, externalID int64, role string) {
	w.t.Helper()
	_, err := db.Insert[row.DocumentLink](w.c.DB, db.Set{"provider": Kind, "external_id": externalID, "connection_id": conn.ID,
		"owner_type": "asset", "owner_id": asset.ID, "role": role})
	w.must(err)
}

func TestSyncReadsTheScope(t *testing.T) {
	w := newWorld(t)
	conn := w.connect("test-token", scopeConfig)
	w.f.add(fakeDoc{ID: 10, Title: "Dishwasher receipt", Tags: []int64{2, 4}, Correspondent: new(int64(20)), Created: "2026-03-04",
		Fields: map[int64]any{7: "2028-03-04", 8: "2029-03-04", 99: "ignored"}, Notes: []fakeNote{{ID: 1, Note: "x"}}})
	w.f.add(fakeDoc{ID: 11, Title: "Boiler manual", Tags: []int64{3}})
	w.f.add(fakeDoc{ID: 12, Title: "Lease", Tags: []int64{1}})
	w.f.add(fakeDoc{ID: 13, Title: "Private letter", Tags: []int64{4}})
	w.f.add(fakeDoc{ID: 14, Title: "Untagged"})

	if got := w.sync(0, conn); got.status != "ok" || !got.full || got.stored != 3 {
		t.Fatalf("%+v", got)
	}
	rows := w.rows(conn)
	if !slices.Equal(w.ids(conn), []int64{10, 11, 12}) {
		t.Fatal(w.ids(conn))
	}
	first := rows[0]
	if first.Title != "Dishwasher receipt" || *first.CreatedDate != "2026-03-04" || *first.CorrespondentName != "Example Shop" ||
		!slices.Equal(first.TagNames, []string{"Receipt", "Private"}) || first.NoteCount != 1 || !first.OwnerVisible ||
		!sameJSON(string(first.CustomFields), `{"warrantyUntil":"2028-03-04","warrantyExtendedUntil":"2029-03-04"}`) {
		t.Errorf("%+v %s", first, first.CustomFields)
	}
	if !sameJSON(string(rows[2].CustomFields), `{"warrantyUntil":null,"warrantyExtendedUntil":null}`) {
		t.Errorf("%s", rows[2].CustomFields)
	}
	if after := w.reload(conn); after.Status != "ok" || after.ConsecutiveFailures != 0 {
		t.Error(after.Status)
	}
	list := w.f.to("/api/documents/", "GET")[0]
	if list.header.Get("Authorization") != "Token test-token" || strings.Contains(list.query.Get("fields"), "content") ||
		list.query.Get("tags__id__in") != "1,2,3" {
		t.Error(list.query)
	}

	// Without a scope nothing is read but linked documents, and the connection is still checked.
	empty := w.connect("test-token", map[string]any{})
	if got := w.sync(0, empty); got.status != "ok" || got.stored != 0 || len(w.rows(empty)) != 0 {
		t.Errorf("%+v", got)
	}
}

func TestSyncIncrementalAndFull(t *testing.T) {
	w := newWorld(t)
	conn := w.connect("test-token", scopeConfig)
	w.f.add(fakeDoc{ID: 10, Title: "Old", Tags: []int64{1}})
	w.f.add(fakeDoc{ID: 11, Title: "Newer", Tags: []int64{1}, Modified: "2026-09-10T08:00:00+00:00"})
	w.sync(0, conn)
	w.f.forget()

	w.f.add(fakeDoc{ID: 12, Title: "Added later", Tags: []int64{1}, Modified: "2026-09-20T08:00:00+00:00"})
	w.f.docs[10].Title = "Old but not touched"
	// The newest document seen is read again (a second of overlap), the new one is added.
	if got := w.sync(30*minute, conn); got.full || got.stored != 2 {
		t.Fatalf("%+v", got)
	}
	asked := w.f.to("/api/documents/", "GET")[0]
	if asked.query.Get("modified__gt") != "2026-09-10T07:59:59.000Z" || asked.query.Get("ordering") != "modified" {
		t.Error(asked.query)
	}
	if got := w.rows(conn); got[0].Title != "Old" || got[2].Title != "Added later" {
		t.Error(got)
	}

	// Once a day everything is read again, which drops what left the scope or the account's view.
	w.f.docs[10].Tags = []int64{4}
	delete(w.f.docs, 11)
	if got := w.sync(60*minute, conn); got.full || got.removed != 0 || len(w.rows(conn)) != 3 {
		t.Errorf("%+v", got)
	}
	if got := w.sync(dates.DayMS+61*minute, conn); !got.full || got.removed != 2 || !slices.Equal(w.ids(conn), []int64{12}) {
		t.Errorf("%+v %v", got, w.ids(conn))
	}

	// A changed scope reads from scratch.
	w.f.add(fakeDoc{ID: 13, Tags: []int64{4}})
	config := map[string]any{"sharedTagIds": []int64{1, 4}}
	conn = w.update(conn, db.Set{"config_json": config})
	if got := w.sync(dates.DayMS+62*minute, conn); !got.full || got.stored != 3 {
		t.Errorf("%+v", got)
	}

	// The cache of another address is forgotten.
	clear(w.f.docs)
	w.f.add(fakeDoc{ID: 77, Title: "There", Tags: []int64{1}})
	conn = w.update(conn, db.Set{"base_url": w.f.URL + "/paperless"})
	if got := w.sync(dates.DayMS+63*minute, conn); !got.full || got.removed != 3 || !slices.Equal(w.ids(conn), []int64{77}) {
		t.Errorf("%+v %v", got, w.ids(conn))
	}
}

func TestSyncLinkedDocuments(t *testing.T) {
	w := newWorld(t)
	conn := w.connect("test-token", scopeConfig)
	w.f.strict = true
	w.f.add(fakeDoc{ID: 10, Title: "Not in scope", Tags: []int64{4}, Fields: map[int64]any{7: "2030-01-31"}})
	w.f.add(fakeDoc{ID: 11, Title: "Secret", Tags: []int64{4}, Owner: new(int64(99))})
	asset := w.asset()
	w.link(asset, conn, 10, "receipt")
	w.link(asset, conn, 11, "other")
	w.link(asset, conn, 12, "other")
	// A link of a connection at another address is none of this one's business.
	elsewhere := w.update(w.connect("test-token", map[string]any{}), db.Set{"base_url": "https://elsewhere.example.org"})
	w.link(asset, elsewhere, 13, "other")

	_, err := db.Update[row.Asset](w.c.DB, db.Set{"warranty_source": "document"}, "WHERE id = ?", asset.ID)
	w.must(err)
	if got := w.sync(0, conn); got.status != "ok" || got.stored != 1 || got.hidden != 2 {
		t.Fatalf("%+v", got)
	}
	rows := w.rows(conn)
	if !slices.Equal(w.ids(conn), []int64{10, 11, 12}) || !rows[0].OwnerVisible || rows[1].OwnerVisible || rows[1].Title != "" ||
		rows[2].OwnerVisible {
		t.Error(rows)
	}
	followed, err := db.Get[row.Asset](w.c.DB, asset.ID)
	w.must(err)
	if followed.WarrantyUntil == nil || *followed.WarrantyUntil != "2030-01-31" {
		t.Error("the warranty date did not follow the document")
	}

	// Same modification instant: only the link refresh can notice.
	w.f.docs[10].Title = "After"
	w.sync(minute, conn)
	if got := w.rows(conn)[0].Title; got != "After" {
		t.Error(got)
	}

	// The cache goes with the connection, the household's links stay.
	_, err = db.Delete[row.Connection](w.c.DB, "WHERE id = ?", conn.ID)
	w.must(err)
	links, err := db.List[row.DocumentLink](w.c.DB, "WHERE external_id = 10")
	w.must(err)
	if len(w.rows(conn)) != 0 || len(links) != 1 || links[0].ConnectionID != nil {
		t.Error(links)
	}
}

func TestSyncEachPersonReadsAsThemself(t *testing.T) {
	w := newWorld(t)
	w.f.accounts["token-b"] = fakeUser{ID: 2, Username: "second", Groups: []int64{50}}
	a, b := w.connect("test-token", scopeConfig), w.connect("token-b", scopeConfig)
	off := w.update(w.connect("test-token", scopeConfig), db.Set{"enabled": false})
	w.f.strict = true
	w.f.add(fakeDoc{ID: 10, Title: "Shared lease", Tags: []int64{1}, Owner: new(int64(1)), ViewGroups: []int64{50}})
	w.f.add(fakeDoc{ID: 11, Title: "A's receipt", Tags: []int64{2}, Owner: new(int64(1))})
	w.f.add(fakeDoc{ID: 12, Title: "B's receipt", Tags: []int64{2}, Owner: new(int64(2))})
	results, err := syncAll(t.Context(), w.c, false)
	w.must(err)
	if len(results) != 2 || !slices.Equal(w.ids(a), []int64{10, 11}) || !slices.Equal(w.ids(b), []int64{10, 12}) || len(w.rows(off)) != 0 {
		t.Error(results, w.ids(a), w.ids(b))
	}
}

func TestSyncFailures(t *testing.T) {
	var logged strings.Builder
	logs.Observe = func(_ string, line []byte) { logged.Write(line) }
	t.Cleanup(func() { logs.Observe = nil })
	w := newWorld(t)
	conn := w.connect("very-secret-token", scopeConfig)
	if got := w.sync(0, conn); got.status != "failed" || got.code != "unauthorized" || got.failures != 1 {
		t.Fatalf("%+v", got)
	}
	if after := w.reload(conn); after.Status != "error" || *after.LastError != "unauthorized" {
		t.Error(after.Status)
	}
	if got := w.sync(minute/2, conn); got.status != "backoff" {
		t.Errorf("%+v", got)
	}
	if got := w.sync(minute+1000, conn); got.failures != 2 {
		t.Errorf("%+v", got)
	}
	if got, err := syncConnection(t.Context(), w.at(minute+2000), w.reload(conn), true); err != nil || got.failures != 3 {
		t.Errorf("%+v %v", got, err)
	}
	if text := logged.String(); !strings.Contains(text, "paperless.sync_failed") || strings.Contains(text, "very-secret-token") ||
		strings.Contains(text, "Invalid token") {
		t.Error(text)
	}

	// A failure leaves the cache alone, a later success clears the error.
	good := w.connect("test-token", scopeConfig)
	w.f.add(fakeDoc{ID: 10, Title: "Kept", Tags: []int64{1}})
	w.sync(0, good)
	w.f.failNext("/api/documents/", 500)
	if got := w.sync(dates.DayMS+minute, good); got.status != "failed" || got.code != "server" || len(w.rows(good)) != 1 {
		t.Errorf("%+v", got)
	}
	got, err := syncConnection(t.Context(), w.at(dates.DayMS+20*minute), w.reload(good), true)
	w.must(err)
	if after := w.reload(good); got.status != "ok" || after.Status != "ok" || after.LastError != nil || after.ConsecutiveFailures != 0 {
		t.Errorf("%+v %+v", got, after)
	}
}

func TestRegisterAndSweep(t *testing.T) {
	w := newWorld(t)
	if _, ok := core.DocumentProviders.Get(Kind); !ok {
		t.Fatal("no provider")
	}
	if _, ok := core.Integrations.Get(Kind); !ok {
		t.Fatal("no integration")
	}

	conn := w.connect("test-token", scopeConfig)
	conn = w.update(conn, db.Set{"consecutive_failures": 3, "last_checked_at": dates.Instant(dates.DayMS * 40000)})
	forced.Store(false)
	// A failing connection waits, until it is saved again.
	w.must(Sweep(t.Context(), w.at(0)))
	if len(w.f.to("/api/", "")) != 0 {
		t.Error("asked although backing off")
	}
	job.Asked()
	w.must(core.OnConnectionChanged.Emit(w.c, "homeassistant"))
	if _, ok := job.Asked(); ok {
		t.Error("another system's connection")
	}
	w.must(core.OnConnectionChanged.Emit(w.c, Kind))
	if pause, ok := job.Asked(); !ok || pause != settle {
		t.Error("asked for no pass after a new connection")
	}
	w.must(core.OnDocumentLinksChanged.Emit(w.c, struct{}{}))
	if _, ok := job.Asked(); !ok {
		t.Error("asked for no pass after a new link")
	}
	w.must(Sweep(t.Context(), w.at(0)))
	if after := w.reload(conn); after.Status != "ok" || forced.Load() {
		t.Error(after.Status)
	}
}

func TestRemove(t *testing.T) {
	remove := Register()
	remove()
	_, provider := core.DocumentProviders.Get(Kind)
	_, kind := core.Integrations.Get(Kind)
	if provider || kind {
		t.Error("still registered")
	}
}
