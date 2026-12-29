package core

import (
	"encoding/json/v2"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Tables the activity log says nothing about: signing in (auth_events has that), what is worked out, copied from another
// system or kept for sending, the readings of sensors, and what the forecast counts, which changes no record. A new table has to be in activityTables or here.
var notInActivity = []string{
	"activity_log", "sessions", "auth_events", "two_factor", "recovery_codes", "passkeys", "api_tokens", "task_state", "notifications",
	"doc_page_revisions", "tire_set_events", "calendar_links", "external_documents", "external_document_sync", "document_uploads", "signals",
	"signal_samples", "external_dates", "pending_reactions", "notification_deliveries", "idempotency_keys", "notification_targets",
	"notification_prefs", "push_subscriptions", "push_app_devices", "finance_suggestions", "finance_sync_state", "cost_link_removals",
	"cost_forecast_choices",
}

func TestActivityCoversEveryColumn(t *testing.T) {
	for _, table := range row.Tables {
		spec := activityTables[table.Name]
		if (spec != nil) == slices.Contains(notInActivity, table.Name) {
			t.Errorf("%s: recorded %v, listed as not recorded %v", table.Name, spec != nil, slices.Contains(notInActivity, table.Name))
		}
		if spec == nil || spec.item != nil {
			continue
		}
		known := append([]string{"id", "created_at", "updated_at", spec.owner, spec.parentID, spec.parentKinds}, spec.skipped...)
		for _, f := range spec.fields {
			known = append(known, f.column, f.with)
		}
		for _, s := range spec.states {
			known = append(known, s.column)
		}
		for _, c := range table.Columns {
			if !slices.Contains(known, c.Name) {
				t.Errorf("%s.%s is neither recorded nor skipped", table.Name, c.Name)
			}
		}
		for _, name := range known {
			if name != "" && !slices.ContainsFunc(table.Columns, func(c db.Column) bool { return c.Name == name }) &&
				!slices.Contains([]string{"id", "created_at", "updated_at"}, name) {
				t.Errorf("%s has no %s", table.Name, name)
			}
		}
	}
	for _, kind := range contract.ActivityEntityTypes {
		if activityEntities[kind] == "" {
			t.Errorf("no table has the entries of %s", kind)
		}
	}
	for _, kinds := range [][]string{contract.CommentEntityTypes, contract.AttachmentOwnerTypes, contract.DocumentLinkOwnerTypes} {
		for _, kind := range kinds {
			if other := activityOwners[kind]; other != "" {
				kind = other
			}
			if activityEntities[kind] == "" && kind != "task_step" {
				t.Errorf("the log cannot say what a %s is", kind)
			}
		}
	}
}

// itemFields are the fields that lists of a record are told as.
var itemFields = map[string][]string{
	"floor_plan_rooms": {"rooms"}, "floor_plan_assets": {"floorPlanRoomId"}, "vehicle_models": {"vehicleModel"}, "asset_contacts": {"contacts"},
	"asset_parts": {"parts"}, "task_steps": {"steps"}, "task_parts": {"parts"}, "task_prep_completions": {"completedAt"},
	"defect_events": {"correspondence"}, "insurance_policy_assets": {"assets"}, "cost_book_participants": {"participants", "archivedParticipants"},
	"cost_entry_tags": {"tags"}, "cost_entry_shares": {"shares", "shareAmounts"}, "cost_entry_payers": {"payers"},
}

// What the server tells has a name in the messages, by which the web app and both phone apps show it.
func TestActivityFieldsHaveNames(t *testing.T) {
	raw, err := os.ReadFile("../../src/lib/activity/choices.json")
	if err != nil {
		t.Fatal(err)
	}
	var choices map[string]string
	if err := json.Unmarshal(raw, &choices); err != nil {
		t.Fatal(err)
	}
	named := func(field string) {
		key := "activity_field_" + strings.ToLower(regexp.MustCompile("([A-Z])").ReplaceAllString(field, "_$1"))
		if !i18n.Has(key) {
			t.Errorf("no message %s", key)
		}
	}
	var fields func(entity string, list []activityField)
	fields = func(entity string, list []activityField) {
		for _, f := range list {
			if f.parts != nil {
				fields(entity, f.parts)
				continue
			}
			named(f.name)
			if _, known := choices[entity+"."+f.name]; known != (f.kind == contract.ActivityValueTypeChoice) {
				t.Errorf("choices.json and %s.%s", entity, f.name)
			}
			delete(choices, entity+"."+f.name)
		}
	}
	for name, spec := range activityTables {
		if (spec.item != nil) != (itemFields[name] != nil) {
			t.Errorf("itemFields and %s", name)
		}
		for _, f := range itemFields[name] {
			named(f)
		}
		fields(or(filled(&spec.entity), spec.parentType), spec.fields)
	}
	delete(choices, "asset.contacts")
	if len(choices) > 0 {
		t.Errorf("no such choices: %v", choices)
	}
	for _, kind := range contract.ActivityEntityTypes {
		if !i18n.Has("activity_type_" + kind) {
			t.Errorf("no message for %s", kind)
		}
	}
}

// Columns with secrets, for signing in or of another system, are never kept.
func TestActivityKeepsNoSecrets(t *testing.T) {
	for name, spec := range activityTables {
		for _, f := range spec.fields {
			for _, word := range []string{"token", "hash", "secret", "password", "config", "base_url"} {
				if strings.Contains(f.column, word) && f.column != "include_secrets" && f.kind != contract.ActivityValueTypeChanged {
					t.Errorf("the log keeps %s.%s", name, f.column)
				}
			}
		}
	}
}

type activityHouse struct {
	*app.Ctx
	t    *testing.T
	anna string
	ben  string
}

func newActivityHouse(t *testing.T) activityHouse {
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	t.Setenv("HAUSWART_FILES_DIR", t.TempDir())
	d := golden.NewDB(t)
	db.ReportsMustWork = true
	if err := RecordActivity(d); err != nil {
		t.Fatal(err)
	}
	h := activityHouse{Ctx: app.New(d.Session(), clock.Now()), t: t}
	for _, name := range []string{"anna", "ben"} {
		user, err := db.Insert[row.User](h.DB, db.Set{"username": name, "display_name": strings.ToUpper(name[:1]) + name[1:], "password_hash": "geheim"})
		if err != nil {
			t.Fatal(err)
		}
		if name == "anna" {
			h.anna = user.ID
		} else {
			h.ben = user.ID
		}
	}
	h.as(h.anna, contract.ActivitySourceWeb)
	h.exec("DELETE FROM activity_log")
	return h
}

// as starts the next action.
func (h activityHouse) as(user, source string) {
	h.User = &app.User{ID: user, Role: "admin", Locale: "de"}
	h.DB.Origin = &db.Origin{UserID: &user, Source: source, Batch: db.NewID()}
}

func (h activityHouse) exec(query string, args ...any) {
	h.t.Helper()
	if _, err := h.DB.Exec(query, args...); err != nil {
		h.t.Fatal(err)
	}
}

func (h activityHouse) log(q contract.ListActivityQuery) []contract.ActivityEntry {
	h.t.Helper()
	if q.Limit == 0 {
		q.Limit = 50
	}
	page, err := ListActivity(h.Ctx, q)
	if err != nil {
		h.t.Fatal(err)
	}
	return page.Items
}

// told is the newest action in short: `updated asset Mixer: name Oven>Mixer`.
func told(entries []contract.ActivityEntry) []string {
	side := func(values []contract.ActivityValue) string {
		return strings.Join(mapSlice(values, func(v contract.ActivityValue) string {
			text := v.Value
			if v.Label != nil {
				text = *v.Label + "=" + v.Value
			}
			return text + or(v.Currency, "")
		}), ",")
	}
	return mapSlice(entries, func(e contract.ActivityEntry) string {
		out := e.Action + " " + e.EntityType + " " + or(e.Title, "-")
		for _, c := range e.Changes {
			if c.Type == contract.ActivityValueTypeChanged {
				out += "; " + c.Field
			} else {
				out += "; " + c.Field + " " + side(c.Before) + ">" + side(c.After)
			}
		}
		return out
	})
}

func (h activityHouse) wants(entries []contract.ActivityEntry, want ...string) {
	h.t.Helper()
	if got := told(entries); !slices.Equal(got, want) {
		h.t.Errorf("the log says\n  %s\nand not\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func TestActivityOfAnAsset(t *testing.T) {
	h := newActivityHouse(t)
	kitchen := must(CreateRoom(h.Ctx, contract.CreateRoomRequest{Name: "Küche"}))
	h.as(h.anna, contract.ActivitySourceWeb)
	asset := must(db.Insert[row.Asset](h.DB, db.Set{"name": "Ofen", "slug": "ofen", "qr_slug": "q", "room_id": kitchen.ID, "notes": "neu"}))
	all := h.log(contract.ListActivityQuery{})
	h.wants(all[:1], "created asset Ofen; name >Ofen; kind >device; roomId >Küche="+kitchen.ID+"; notes >neu")
	if e := all[0]; e.Actor == nil || e.Actor.DisplayName != "Anna" || or(e.URL, "") != "/assets/"+asset.ID || e.Related != 0 {
		t.Errorf("%+v", e)
	}

	// The same values again are no change, and neither is what the log leaves out.
	h.as(h.ben, contract.ActivitySourceApp)
	h.exec("UPDATE assets SET name = 'Ofen', slug = 'backofen', updated_at = 1 WHERE id = ?", asset.ID)
	if n := len(h.log(contract.ListActivityQuery{ActorID: &h.ben})); n != 0 {
		t.Errorf("%d entries for nothing", n)
	}
	h.exec("UPDATE assets SET name = 'Backofen', purchase_date = '2026-01-02' WHERE id = ?", asset.ID)
	h.exec("INSERT INTO vehicle_details (asset_id, plate) VALUES (?, 'ZH 1')", asset.ID)
	h.exec("UPDATE assets SET archived_at = 5 WHERE id = ?", asset.ID)
	h.wants(h.log(contract.ListActivityQuery{BatchID: ptr(h.DB.Origin.Batch)}),
		"updated asset Backofen; name Ofen>Backofen; purchaseDate >2026-01-02",
		"updated asset Backofen; plate >ZH 1; odometerUnit >km",
		"archived asset Backofen")

	// Everything that goes with it is one action, behind the device.
	h.exec("INSERT INTO asset_notes (id, asset_id, body) VALUES ('n', ?, 'Tür klemmt')", asset.ID)
	h.exec("INSERT INTO odometer_readings (id, asset_id, date, value) VALUES ('o', ?, '2026-01-03', 12.5)", asset.ID)
	h.as(h.anna, contract.ActivitySourceAssistant)
	h.exec("DELETE FROM assets WHERE id = ?", asset.ID)
	first := h.log(contract.ListActivityQuery{EntityType: ptr("asset"), EntityID: &asset.ID})[0]
	if first.Action != "deleted" || first.Related != 2 || first.URL != nil || first.Source != contract.ActivitySourceAssistant {
		t.Errorf("%+v", first)
	}
	h.wants(h.log(contract.ListActivityQuery{BatchID: &first.BatchID}),
		"deleted asset Backofen; name Backofen>; kind device>; roomId Küche="+kitchen.ID+">; purchaseDate 2026-01-02>; notes neu>; plate ZH 1>; odometerUnit km>",
		"deleted asset_note Tür klemmt; body Tür klemmt>; status open>",
		"deleted odometer_reading -; value 12.5>; date 2026-01-03>")
}

func TestActivityOfACostEntry(t *testing.T) {
	h := newActivityHouse(t)
	book := must(db.Value[string](h.DB, "SELECT id FROM cost_books WHERE slug = 'wohnung'"))
	insert := func(id string, bps ...int) {
		for i, user := range []string{h.anna, h.ben} {
			h.exec("INSERT INTO cost_entry_shares (entry_id, user_id, share_bps) VALUES (?, ?, ?)", id, user, bps[i])
		}
	}
	err := h.Tx(func() error {
		h.exec("INSERT INTO cost_entries (id, book_id, date, title, amount_minor, currency, category) VALUES ('c', ?, '2026-01-02', 'Farbe', 1250, 'CHF', 'other')", book)
		insert("c", 5000, 5000)
		return nil
	})
	must(0, err)
	h.wants(h.log(contract.ListActivityQuery{BatchID: ptr(h.DB.Origin.Batch)}),
		"created cost_entry Farbe; title >Farbe; amountMinor >1250CHF; date >2026-01-02; category >other; bookId >Wohnung="+book+
			"; splitMode >ownership; countsAsExpense >true; deductible >unknown; shares >Anna=5000,Ben=5000")

	// The shares written anew are a change only where they differ, and one of the entry.
	h.exec("INSERT INTO cost_tags (id, name) VALUES ('t', 'Ferien')")
	h.as(h.ben, contract.ActivitySourceWeb)
	err = h.Tx(func() error {
		h.exec("UPDATE cost_entries SET amount_minor = 1300 WHERE id = 'c'")
		h.exec("DELETE FROM cost_entry_shares WHERE entry_id = 'c'")
		insert("c", 5000, 5000)
		h.exec("INSERT INTO cost_entry_tags (entry_id, tag_id) VALUES ('c', 't')")
		return nil
	})
	must(0, err)
	h.wants(h.log(contract.ListActivityQuery{ActorID: &h.ben}), "updated cost_entry Farbe; amountMinor 1250CHF>1300CHF; tags >Ferien=t")

	h.as(h.anna, contract.ActivitySourceWeb)
	h.exec("DELETE FROM cost_tags WHERE id = 't'")
	h.wants(h.log(contract.ListActivityQuery{BatchID: ptr(h.DB.Origin.Batch)}),
		"deleted cost_tag Ferien; name Ferien>; color gray>", "updated cost_entry Farbe; tags Ferien=t>")
}

func TestActivityForgetsWhatWasUndone(t *testing.T) {
	h := newActivityHouse(t)
	boom := app.Conflict("no")
	h.Tx(func() error {
		h.exec("INSERT INTO contacts (id, name) VALUES ('a', 'Anna Muster')")
		h.Tx(func() error {
			h.exec("INSERT INTO contacts (id, name) VALUES ('b', 'Ben Muster')")
			return boom
		})
		// A statement that fails half way leaves nothing either.
		if _, err := h.DB.Exec("INSERT INTO contacts (id, name) VALUES ('c', 'Carla Muster'), ('a', 'Noch einmal')"); err == nil {
			t.Error("the same id twice")
		}
		return nil
	})
	h.Tx(func() error {
		h.exec("INSERT INTO contacts (id, name) VALUES ('d', 'Dora Muster')")
		return boom
	})
	h.wants(h.log(contract.ListActivityQuery{}), "created contact Anna Muster; name >Anna Muster; kind >other")
}

func TestActivityKeepsPrivateThingsPrivate(t *testing.T) {
	h := newActivityHouse(t)
	h.exec("INSERT INTO connections (id, kind, user_id, base_url, token_enc) VALUES ('mine', 'paperless', ?, 'https://docs.example.org', 'abc')", h.anna)
	h.exec("INSERT INTO connections (id, kind, base_url, token_enc) VALUES ('ours', 'homeassistant', 'https://ha.example.org', 'abc')")
	h.exec("UPDATE connections SET base_url = 'https://other.example.org', token_enc = 'def', status = 'ok'")
	if got := h.log(contract.ListActivityQuery{BatchID: ptr(h.DB.Origin.Batch)}); len(got) != 4 || !got[0].OnlyYou || got[1].OnlyYou {
		t.Errorf("%+v", got)
	} else {
		h.wants(got, "created connection paperless; enabled >true", "created connection homeassistant; enabled >true",
			"updated connection paperless; baseUrl; token", "updated connection homeassistant; baseUrl; token")
	}
	id := h.log(contract.ListActivityQuery{EntityID: ptr("mine")})[0].ID
	h.User = &app.User{ID: h.ben, Role: "admin"}
	seen := h.log(contract.ListActivityQuery{})
	h.wants(seen, "created connection homeassistant; enabled >true")
	if seen[0].Related != 1 {
		t.Errorf("Ben is told of %d others", seen[0].Related)
	}
	if _, err := GetActivity(h.Ctx, id); !app.HasCode(err, contract.ErrorCodeNotFound) {
		t.Errorf("Ben reads it: %v", err)
	}
	stored := must(db.Value[string](h.DB, "SELECT group_concat(changes_json) FROM activity_log"))
	if strings.Contains(stored, "example.org") || strings.Contains(stored, "abc") {
		t.Error(stored)
	}
}

func TestActivityLeavesSecretsAndCommentsOut(t *testing.T) {
	h := newActivityHouse(t)
	page := must(CreatePage(h.Ctx, contract.CreatePageRequest{Title: "Keller", Section: "general",
		BodyMd: "Der Schlüssel hängt links.\n\n:::secret\nCode 4711\n:::\n"}))
	h.as(h.anna, contract.ActivitySourceWeb)
	must(UpdatePage(h.Ctx, page.Slug, contract.UpdatePageRequest{Rev: page.Rev,
		BodyMd: ptr("Der Schlüssel hängt links.\n\n:::secret\nCode 4712\n:::\n")}))
	h.wants(h.log(contract.ListActivityQuery{BatchID: ptr(h.DB.Origin.Batch)}), "updated doc_page Keller; bodyMd")
	h.as(h.anna, contract.ActivitySourceWeb)
	h.exec("INSERT INTO contacts (id, name, notes) VALUES ('a', 'Hauswart', 'Hallo\n:::secret\nCode 4713')")
	h.exec("INSERT INTO comments (id, entity_type, entity_id, body_md) VALUES ('k', 'contact', 'a', 'Code 4714')")
	h.exec("UPDATE comments SET body_md = 'Code 4715' WHERE id = 'k'")
	h.exec("UPDATE comments SET body_md = '', deleted_at = 1 WHERE id = 'k'")
	h.exec("DELETE FROM contacts WHERE id = 'a'")
	h.wants(h.log(contract.ListActivityQuery{BatchID: ptr(h.DB.Origin.Batch)}),
		"created contact Hauswart; name >Hauswart; kind >other; notes >Hallo\n", "created comment -", "updated comment -; bodyMd", "deleted comment -",
		"deleted contact Hauswart; name Hauswart>; kind other>; notes Hallo\n>")
	stored := must(db.Value[string](h.DB, "SELECT group_concat(changes_json) FROM activity_log"))
	if strings.Contains(stored, "471") {
		t.Error(stored)
	}
}

func TestActivityList(t *testing.T) {
	h := newActivityHouse(t)
	h.DB.Origin.Batch = ""
	for _, name := range []string{"Ada", "Bea", "Cleo", "Dina"} {
		h.exec("INSERT INTO contacts (name, id) VALUES (?, ?)", name, name)
	}
	var names []string
	q := contract.ListActivityQuery{Limit: 3, Area: ptr(contract.ActivityAreaContacts)}
	for {
		page := must(ListActivity(h.Ctx, q))
		for _, e := range page.Items {
			names = append(names, *e.Title)
		}
		if q.Cursor = page.NextCursor; q.Cursor == nil {
			break
		}
	}
	if !slices.Equal(names, []string{"Dina", "Cleo", "Bea", "Ada"}) {
		t.Error(names)
	}
	long := strings.Repeat("ä", 500)
	h.exec("UPDATE contacts SET notes = ? WHERE id = 'Ada'", long+"x"+long)
	h.exec("UPDATE contacts SET notes = ? WHERE id = 'Ada'", long+"y"+long)
	entry := h.log(contract.ListActivityQuery{Q: ptr("ad")})[0]
	before := entry.Changes[0].Before[0].Value
	if !entry.Changes[0].Cut || !strings.Contains(before, "x") || len(before) > activityCut+10 {
		t.Errorf("cut to %q", before)
	}
	whole := must(GetActivity(h.Ctx, entry.ID))
	if whole.Changes[0].Cut || whole.Changes[0].Before[0].Value != long+"x"+long {
		t.Error("not whole")
	}
	h.exec("INSERT INTO comments (entity_type, entity_id, body_md, id) VALUES ('contact', 'Bea', 'x', 'k')")
	if got := h.log(contract.ListActivityQuery{Area: ptr(contract.ActivityAreaContacts)})[0]; got.EntityType != "comment" || or(got.URL, "") != "/contacts/Bea" {
		t.Errorf("%+v", got)
	}
	today := h.Today
	if n := len(h.log(contract.ListActivityQuery{From: &today, To: &today})); n != 7 {
		t.Errorf("%d today", n)
	}
}
