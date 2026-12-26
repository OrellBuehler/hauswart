package core

import (
	"cmp"
	"context"
	"encoding/base64"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

// recordedCalendarLink is a link as TypeScript hands it to reconcile.
type recordedCalendarLink struct {
	ID          string  `json:"id"`
	Kind        string  `json:"kind"`
	ItemID      string  `json:"itemId"`
	InstanceKey string  `json:"instanceKey"`
	Ref         string  `json:"ref"`
	RemoteUID   *string `json:"remoteUid"`
	Status      string  `json:"status"`
	ContentHash string  `json:"contentHash"`
	PushedAt    *int64  `json:"pushedAt"`
}

func (l recordedCalendarLink) row() row.CalendarLink {
	out := row.CalendarLink{ID: l.ID, Kind: l.Kind, ItemID: l.ItemID, InstanceKey: l.InstanceKey, Ref: l.Ref,
		RemoteUid: l.RemoteUID, Status: l.Status, ContentHash: l.ContentHash}
	if l.PushedAt != nil {
		out.LastPushedAt = dates.At(*l.PushedAt)
	}
	return out
}

func recordedCalendarLinkOf(l *row.CalendarLink) *recordedCalendarLink {
	if l == nil {
		return nil
	}
	out := &recordedCalendarLink{ID: l.ID, Kind: l.Kind, ItemID: l.ItemID, InstanceKey: l.InstanceKey, Ref: l.Ref,
		RemoteUID: l.RemoteUid, Status: l.Status, ContentHash: l.ContentHash}
	if l.LastPushedAt != nil {
		out.PushedAt = new(int64(*l.LastPushedAt))
	}
	return out
}

// recordedCalendarOp is a step in the shape of TypeScript, which has other fields for each type.
func recordedCalendarOp(op calendarOp) map[string]any {
	out := map[string]any{"type": op.Type}
	switch op.Type {
	case opSkip:
		out["ref"], out["reason"] = op.Ref, "create_unsupported"
		return out
	case opDelete:
		out["ref"], out["uid"], out["link"], out["reason"] = op.Ref, op.UID, recordedCalendarLinkOf(op.Link), op.Reason
		return out
	case opForget:
		out["link"] = recordedCalendarLinkOf(op.Link)
		return out
	}
	out["item"], out["link"] = op.Item, recordedCalendarLinkOf(op.Link)
	switch op.Type {
	case opCreate:
		out["recreate"] = op.Link != nil
	case opUpdate, opReplace, opAdopt, opAcknowledge:
		out["uid"] = op.UID
	}
	return out
}

func calendarLinkRows(recorded []recordedCalendarLink) []row.CalendarLink {
	out := make([]row.CalendarLink, len(recorded))
	for i, l := range recorded {
		out[i] = l.row()
	}
	return out
}

type recordedCalendarTarget struct {
	ID                  string `json:"id"`
	ConsecutiveFailures int64  `json:"consecutiveFailures"`
}

func (t recordedCalendarTarget) stored(c *app.Ctx) (row.CalendarTarget, error) {
	found, err := db.Get[row.CalendarTarget](c.DB, t.ID)
	if err != nil || found == nil {
		return row.CalendarTarget{}, orNotFound(err, "Calendar target")
	}
	found.ConsecutiveFailures = t.ConsecutiveFailures
	return *found, nil
}

type recordedCalendarCaller struct {
	ID    string `json:"id"`
	Admin bool   `json:"admin"`
}

func (who recordedCalendarCaller) on(c *app.Ctx) {
	c.User = &app.User{ID: who.ID}
	c.Principal = &app.Principal{User: *c.User}
	if who.Admin {
		c.Principal.Scopes = []string{"admin"}
	}
}

func TestCalendarSyncAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/calendarsync.json.gz", map[string]any{
		"markerLine": func(_ *app.Ctx, ref string) string { return MarkerLine(ref) },
		"parseMarker": func(_ *app.Ctx, text string) *string {
			if ref := ParseMarker(text); ref != "" {
				return &ref
			}
			return nil
		},
		"kindOfRef": func(_ *app.Ctx, ref string) *string {
			if kind := kindOfRef(ref); kind != "" {
				return &kind
			}
			return nil
		},
		"horizon": func(_ *app.Ctx, now int64) map[string]int64 {
			from, to := syncHorizon(now, config.TimeZone())
			return map[string]int64{"from": from, "to": to}
		},
		"readRange": func(_ *app.Ctx, now int64) map[string]int64 {
			from, to := syncReadRange(now, config.TimeZone())
			return map[string]int64{"from": from, "to": to}
		},
		"itemHash": func(_ *app.Ctx, item CalendarItem, fingerprint string) string { return itemHash(item, fingerprint) },
		"reconcile": func(_ *app.Ctx, in struct {
			Desired        []desiredItem                 `json:"desired"`
			Links          []recordedCalendarLink        `json:"links"`
			Remote         []RemoteEvent                 `json:"remote"`
			Capabilities   contract.CalendarCapabilities `json:"capabilities"`
			OnRemoteDelete string                        `json:"onRemoteDelete"`
			Kinds          struct {
				Set []string `json:"$set"`
			} `json:"kinds"`
			Now int64 `json:"now"`
		}) any {
			operations, unconfirmed := reconcile(reconcileInput{Desired: in.Desired, Links: calendarLinkRows(in.Links), Remote: in.Remote,
				Capabilities: in.Capabilities, OnRemoteDelete: in.OnRemoteDelete, Kinds: in.Kinds.Set, Now: in.Now})
			out := []map[string]any{}
			for _, op := range operations {
				out = append(out, recordedCalendarOp(op))
			}
			return map[string]any{"operations": out, "unconfirmed": unconfirmed}
		},
		"hasPendingChanges": func(_ *app.Ctx, desired []desiredItem, recorded []recordedCalendarLink) bool {
			return hasPendingChanges(desired, calendarLinkRows(recorded))
		},
		"buildDesiredItems": func(c *app.Ctx, in struct {
			Config      contract.CalendarTargetConfig `json:"config"`
			UserID      *string                       `json:"userId"`
			Alarms      bool                          `json:"alarms"`
			Fingerprint string                        `json:"fingerprint"`
		}) ([]desiredItem, error) {
			return buildDesiredItems(c, itemSettings(in))
		},
		"itemSettingsOf": func(c *app.Ctx, t recordedCalendarTarget) (any, error) {
			stored, err := t.stored(c)
			if err != nil {
				return nil, err
			}
			s, err := itemSettingsOf(c, stored)
			// The fingerprint is the provider's, and there is none here.
			return map[string]any{"config": s.Config, "userId": s.UserID, "alarms": s.Alarms}, err
		},
		"saveCapabilities": func(c *app.Ctx, t recordedCalendarTarget, capabilities contract.CalendarCapabilities) error {
			stored, err := t.stored(c)
			if err != nil {
				return err
			}
			return saveCapabilities(c, stored, capabilities)
		},
		"saveRemoteName": func(c *app.Ctx, t recordedCalendarTarget, name string) error {
			stored, err := t.stored(c)
			if err != nil {
				return err
			}
			return saveRemoteName(c, stored, name)
		},
		"recordTargetOk": recordTargetOk,
		"recordTargetFailure": func(c *app.Ctx, t recordedCalendarTarget, code string, counts *contract.CalendarSyncCounts) (int64, error) {
			stored, err := t.stored(c)
			if err != nil {
				return 0, err
			}
			return stored.ConsecutiveFailures + 1, recordTargetFailure(c, stored, code, counts)
		},
		"listLinks": func(c *app.Ctx, targetID string) ([]*recordedCalendarLink, error) {
			found, err := calendarLinks(c, targetID)
			out := []*recordedCalendarLink{}
			for _, l := range found {
				out = append(out, recordedCalendarLinkOf(&l))
			}
			return out, err
		},
		"countLinks": countCalendarLinks,
		"saveLink": func(c *app.Ctx, targetID string, item desiredItem, v struct {
			RemoteUID   *string `json:"remoteUid"`
			Status      string  `json:"status"`
			ContentHash string  `json:"contentHash"`
			PushedAt    *int64  `json:"pushedAt"`
		}) error {
			values := calendarLinkValues{RemoteUID: v.RemoteUID, Status: v.Status, Hash: v.ContentHash}
			if v.PushedAt != nil {
				values.PushedAt = dates.At(*v.PushedAt)
			}
			return saveCalendarLink(c, targetID, item, values)
		},
		"setLinkUid": setCalendarLinkUID,
		"deleteLink": deleteCalendarLink,
		"listTargets": func(c *app.Ctx, who recordedCalendarCaller) ([]contract.CalendarTarget, error) {
			who.on(c)
			page, err := ListCalendarTargets(c)
			return page.Items, err
		},
		"updateTarget": func(c *app.Ctx, who recordedCalendarCaller, id string, in contract.UpdateCalendarTargetRequest) (contract.CalendarTarget, error) {
			who.on(c)
			return UpdateCalendarTarget(c, id, in)
		},
	}, // Stored JSON read with its schema, and reads by id:
		"configOf", "statsOf", "getTargetRow",
		// These call the provider of the TypeScript test; the API tests cover them.
		"createTarget", "deleteTarget", "syncNow", "isRemote")
}

// memoryCalendar is a calendar provider and its one calendar in memory, with failures injected by step.
type memoryCalendar struct {
	events []RemoteEvent
	// fails are the codes the next calls of a step (open, create, update, delete) fail with; "" lets one through.
	fails map[string][]string
	// silent does not tell the id of a new event, unmarked also loses its marker.
	silent, unmarked bool
	opened, made     int
}

func (m *memoryCalendar) fail(step string) error {
	codes := m.fails[step]
	if len(codes) == 0 {
		return nil
	}
	m.fails[step] = codes[1:]
	if codes[0] == "" {
		return nil
	}
	return &IntegrationError{Code: codes[0], Message: "injected " + codes[0]}
}

func (m *memoryCalendar) ListCalendars(context.Context, ResolvedConnection) ([]contract.ExternalCalendar, error) {
	return nil, nil
}

func (m *memoryCalendar) Open(context.Context, ResolvedConnection, string) (CalendarSession, error) {
	m.opened++
	return m, m.fail("open")
}

func (m *memoryCalendar) Fingerprint(map[string]any) string { return "" }
func (m *memoryCalendar) Name() string                      { return "Example calendar" }
func (m *memoryCalendar) Capabilities() contract.CalendarCapabilities {
	return contract.CalendarCapabilities{Create: true, Update: true, Delete: true}
}

func (m *memoryCalendar) ListEvents(context.Context, int64, int64) ([]RemoteEvent, error) {
	return slices.Clone(m.events), nil
}

func (m *memoryCalendar) Create(_ context.Context, item CalendarItem) (*string, error) {
	if err := m.fail("create"); err != nil {
		return nil, err
	}
	m.made++
	uid := "uid-" + strconv.Itoa(m.made)
	event := RemoteEvent{UID: &uid, Ref: &item.Ref}
	if m.unmarked {
		event.Ref = nil
	}
	m.events = append(m.events, event)
	if m.silent || m.unmarked {
		return nil, nil
	}
	return &uid, nil
}

func (m *memoryCalendar) Update(context.Context, string, CalendarItem) error { return m.fail("update") }

func (m *memoryCalendar) Delete(_ context.Context, uid string) error {
	if err := m.fail("delete"); err != nil {
		return err
	}
	m.events = slices.DeleteFunc(m.events, func(e RemoteEvent) bool { return *e.UID == uid })
	return nil
}

// calendarFixture is a household connection with one target.
func calendarFixture(t *testing.T) (*app.Ctx, row.CalendarTarget) {
	t.Helper()
	t.Setenv("NODE_ENV", "test")
	t.Setenv("HAUSWART_SECRET_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	c := app.New(golden.NewDB(t).Session(), time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC).UnixMilli())
	token, err := secrets.Encrypt("test-token")
	if err != nil {
		t.Fatal(err)
	}
	connection, err := db.Insert[row.Connection](c.DB, db.Set{"kind": "homeassistant", "base_url": "https://calendars.example.org",
		"token_enc": token, "allow_insecure_tls": false, "enabled": true, "config_json": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	target, err := db.Insert[row.CalendarTarget](c.DB, db.Set{"connection_id": connection.ID, "provider": "homeassistant",
		"remote_calendar_id": "calendar.example_household", "name": "Example", "level": "household", "enabled": true,
		"config_json": contract.CalendarTargetConfig{Kinds: []string{"task_due"}, Direction: "push", Scope: "all",
			TimedMode: "all_day", DueTime: "08:00", DueDurationMinutes: 30, OnRemoteDelete: "recreate",
			ConflictPolicy: "hauswart_wins", Locale: "de"}})
	if err != nil {
		t.Fatal(err)
	}
	return c, target
}

func TestApplyCalendarOps(t *testing.T) {
	item := func(n int) *desiredItem {
		id := strconv.Itoa(n)
		return &desiredItem{CalendarItem: CalendarItem{Ref: "task-" + id}, Kind: "task_due", ItemID: id, Hash: "hash-" + id}
	}
	create := func(n int) calendarOp { return calendarOp{Type: opCreate, Item: item(n)} }
	replace := func(n int) calendarOp {
		return calendarOp{Type: opReplace, Item: item(n), UID: new("old-" + strconv.Itoa(n))}
	}
	update := func(n int) calendarOp {
		return calendarOp{Type: opUpdate, Item: item(n), UID: new("old-" + strconv.Itoa(n)), Link: &row.CalendarLink{ID: "gone"}}
	}
	for _, tc := range []struct {
		name     string
		calendar memoryCalendar
		ops      []calendarOp
		limit    int
		policy   string
		want     contract.CalendarSyncCounts
		failure  string
		// uids of the links afterwards, in the order of their items; "-" for NULL.
		uids []string
	}{
		{name: "ids told", ops: []calendarOp{create(1), create(2)},
			want: contract.CalendarSyncCounts{Created: 2}, uids: []string{"uid-1", "uid-2"}},
		// Only the first is looked up at once, the others together at the end of a run.
		{name: "ids found by the marker", calendar: memoryCalendar{silent: true}, ops: []calendarOp{create(1), create(2)},
			want: contract.CalendarSyncCounts{Created: 2}, uids: []string{"uid-1", "-"}},
		{name: "marker lost", calendar: memoryCalendar{unmarked: true}, ops: []calendarOp{create(1), create(2)},
			want: contract.CalendarSyncCounts{Created: 1, Unconfirmed: 1, Remaining: 1}, failure: "unconfirmed",
			uids: []string{"-"}},
		{name: "limit", ops: []calendarOp{create(1), create(2), create(3)}, limit: 2,
			want: contract.CalendarSyncCounts{Created: 2, Remaining: 1}, uids: []string{"uid-1", "uid-2"}},
		{name: "a replace is two calls, and the first is made whatever it costs", ops: []calendarOp{replace(1), create(2)},
			limit: 1, want: contract.CalendarSyncCounts{Replaced: 1, Remaining: 1}, uids: []string{"uid-1"}},
		{name: "one refused event", calendar: memoryCalendar{fails: map[string][]string{"create": {"bad_request"}}},
			ops: []calendarOp{create(1), create(2)}, want: contract.CalendarSyncCounts{Created: 1, Failed: 1},
			failure: "bad_request", uids: []string{"uid-1"}},
		{name: "calendar out of reach", calendar: memoryCalendar{fails: map[string][]string{"create": {"network"}}},
			ops: []calendarOp{create(1), create(2)}, want: contract.CalendarSyncCounts{Failed: 1, Remaining: 1},
			failure: "network"},
		{name: "five refused events", calendar: memoryCalendar{fails: map[string][]string{
			"create": {"bad_request", "bad_request", "bad_request", "bad_request", "bad_request"}}},
			ops:  []calendarOp{create(1), create(2), create(3), create(4), create(5), create(6)},
			want: contract.CalendarSyncCounts{Failed: 5, Remaining: 1}, failure: "bad_request"},
		{name: "deleted before the change", calendar: memoryCalendar{fails: map[string][]string{"update": {"not_found"}}},
			ops: []calendarOp{update(1)}, want: contract.CalendarSyncCounts{Created: 1}, uids: []string{"uid-1"}},
		{name: "deleted before the change, to be forgotten",
			calendar: memoryCalendar{fails: map[string][]string{"update": {"not_found"}}}, ops: []calendarOp{update(1)},
			policy: "forget", want: contract.CalendarSyncCounts{Forgotten: 1}, uids: []string{"-"}},
		{name: "old event gone already", calendar: memoryCalendar{fails: map[string][]string{"delete": {"not_found"}}},
			ops: []calendarOp{replace(1)}, want: contract.CalendarSyncCounts{Replaced: 1}, uids: []string{"uid-1"}},
		{name: "old event not deleted", calendar: memoryCalendar{fails: map[string][]string{"delete": {"server"}}},
			ops: []calendarOp{replace(1)}, want: contract.CalendarSyncCounts{Failed: 1}, failure: "server"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, target := calendarFixture(t)
			done, err := applyCalendarOps(t.Context(), c, target.ID, &tc.calendar, tc.ops, calendarApplyOptions{
				limit: cmp.Or(tc.limit, maxSyncOperations), onRemoteDelete: cmp.Or(tc.policy, "recreate")})
			if err != nil {
				t.Fatal(err)
			}
			if done.counts != tc.want {
				t.Errorf("counts %+v, wanted %+v", done.counts, tc.want)
			}
			if failure := or(done.failure, contract.CalendarSyncError{}).Code; failure != tc.failure {
				t.Errorf("failure %q, wanted %q", failure, tc.failure)
			}
			links, err := db.List[row.CalendarLink](c.DB, "ORDER BY item_id")
			if err != nil {
				t.Fatal(err)
			}
			var uids []string
			for _, l := range links {
				uids = append(uids, or(l.RemoteUid, "-"))
			}
			if !slices.Equal(uids, tc.uids) {
				t.Errorf("links %v, wanted %v", uids, tc.uids)
			}
		})
	}
}

func TestCalendarSweepBacksOff(t *testing.T) {
	c, target := calendarFixture(t)
	calendar := &memoryCalendar{fails: map[string][]string{"open": {"network", "network", "network", "network"}}}
	t.Cleanup(CalendarProviders.Register("homeassistant", calendar))
	t.Cleanup(func() { clock.Set(0) })
	start := c.Now
	sweep := func(after time.Duration, opened int) {
		t.Helper()
		clock.Set(start + after.Milliseconds())
		if err := SweepCalendarSync(t.Context(), c); err != nil {
			t.Fatal(err)
		}
		if calendar.opened != opened {
			t.Fatalf("after %s the calendar was opened %d times, wanted %d", after, calendar.opened, opened)
		}
	}
	sweep(0, 1)
	sweep(59*time.Second, 1)
	sweep(time.Minute, 2)
	sweep(2*time.Minute, 2)
	sweep(3*time.Minute, 3)
	// A saved target is looked at whatever its back-off says.
	if err := OnCalendarTargetChanged.Emit(c, target.ID); err != nil {
		t.Fatal(err)
	}
	sweep(3*time.Minute+time.Second, 4)
	if _, err := db.Update[row.Connection](c.DB, db.Set{"enabled": false}, ""); err != nil {
		t.Fatal(err)
	}
	sweep(time.Hour, 4)
	stored, err := db.Get[row.CalendarTarget](c.DB, target.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ConsecutiveFailures != 4 || or(stored.LastError, "") != "network" {
		t.Errorf("health %d %q", stored.ConsecutiveFailures, or(stored.LastError, ""))
	}
}
