package homeassistant

import (
	"context"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

var testNow = time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC).UnixMilli()

// override changes a setting of the package for one test.
func override[T any](t *testing.T, setting *T, value T) {
	before := *setting
	*setting = value
	t.Cleanup(func() { *setting = before })
}

func insert[T any](t *testing.T, c *app.Ctx, values db.Set) T {
	t.Helper()
	out, err := db.Insert[T](c.DB, values)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// connected is a database with the household's connection to the fake.
func connected(t *testing.T, f *fakeHA) *app.Ctx {
	t.Helper()
	t.Setenv("NODE_ENV", "test")
	t.Setenv("HAUSWART_SECRET_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	t.Setenv("ORIGIN", "")
	c := app.New(golden.NewDB(t).Session(), testNow)
	token, err := secrets.Encrypt(fakeToken)
	if err != nil {
		t.Fatal(err)
	}
	insert[row.Connection](t, c, db.Set{"kind": kind, "base_url": f.url, "token_enc": token, "allow_insecure_tls": false,
		"enabled": true, "config_json": map[string]any{"appUrl": "https://app.example.org"}})
	return c
}

func connectionTo(f *fakeHA) core.ResolvedConnection {
	return core.ResolvedConnection{ID: "c1", Kind: kind, BaseURL: f.url, Token: fakeToken, AllowLoopback: true,
		Config: map[string]any{"appUrl": "https://app.example.org"}}
}

func clientOf(t *testing.T, connection core.ResolvedConnection) client {
	t.Helper()
	h, err := clientFor(connection)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	failure, ok := errors.AsType[*core.IntegrationError](err)
	if !ok || failure.Code != code {
		t.Errorf("error %v, wanted the code %s", err, code)
	}
}

func TestFailures(t *testing.T) {
	rest := func(ctx context.Context, h client) error { _, err := h.config(ctx); return err }
	socket := func(ctx context.Context, h client) error { _, err := h.areaRegistry(ctx); return err }
	states := func(ctx context.Context, h client) error { _, err := h.states(ctx); return err }
	status := func(status int) func(*fakeHA, *core.ResolvedConnection) {
		return func(f *fakeHA, _ *core.ResolvedConnection) { f.fails["config"] = []int{status} }
	}
	mode := func(mode string) func(*fakeHA, *core.ResolvedConnection) {
		return func(f *fakeHA, _ *core.ResolvedConnection) { f.wsMode = mode }
	}
	refused := func(code string) func(*fakeHA, *core.ResolvedConnection) {
		return func(f *fakeHA, _ *core.ResolvedConnection) {
			f.commandFails["config/area_registry/list"] = []string{code}
		}
	}
	otherToken := func(_ *fakeHA, c *core.ResolvedConnection) { c.Token = "other" }
	noLoopback := func(_ *fakeHA, c *core.ResolvedConnection) { c.AllowLoopback = false }
	nowhere := func(_ *fakeHA, c *core.ResolvedConnection) { c.BaseURL = "http://127.0.0.1:1" }
	for _, tc := range []struct {
		name, code string
		given      func(*fakeHA, *core.ResolvedConnection)
		call       func(context.Context, client) error
	}{
		{"wrong token", "unauthorized", otherToken, rest},
		{"redirect", "redirect", status(301), rest},
		{"forbidden", "forbidden", status(403), rest},
		{"not found", "not_found", status(404), rest},
		{"server error", "server", status(503), rest},
		{"refused", "bad_request", status(400), rest},
		{"wrong shape", "invalid_response", func(f *fakeHA, _ *core.ResolvedConnection) {
			f.states = []object{{"entity_id": 5}}
		}, states},
		{"closed port", "network", nowhere, rest},
		{"loopback", "blocked_host", noLoopback, rest},
		{"wrong token, socket", "unauthorized", otherToken, socket},
		{"loopback, socket", "blocked_host", noLoopback, socket},
		{"closed port, socket", "network", nowhere, socket},
		{"no socket endpoint", "network", mode("no-endpoint"), socket},
		{"silent", "timeout", mode("silent"), socket},
		{"no reply", "timeout", mode("no-reply"), socket},
		{"dropped", "network", mode("drop"), socket},
		{"command error", "bad_request", mode("command-error"), socket},
		{"bad result", "invalid_response", mode("bad-result"), socket},
		{"huge result", "too_large", mode("huge-result"), socket},
		{"not allowed", "forbidden", refused("unauthorized"), socket},
		{"unknown", "not_found", refused("not_found"), socket},
	} {
		t.Run(tc.name, func(t *testing.T) {
			override(t, &requestTimeout, 500*time.Millisecond)
			override(t, &maxWsBytes, 2000)
			f := newFakeHA(t)
			connection := connectionTo(f)
			tc.given(f, &connection)
			wantCode(t, tc.call(t.Context(), clientOf(t, connection)), tc.code)
		})
	}
	t.Run("too large", func(t *testing.T) {
		override(t, &maxJSONBytes, 10)
		wantCode(t, rest(t.Context(), clientOf(t, connectionTo(newFakeHA(t)))), "too_large")
	})
	t.Run("a token that is no token stays out of the error", func(t *testing.T) {
		connection := connectionTo(newFakeHA(t))
		connection.Token = "secret\nvalue"
		_, err := clientFor(connection)
		wantCode(t, err, "unauthorized")
		if strings.Contains(err.Error(), "secret") {
			t.Errorf("the error quotes the token: %v", err)
		}
	})
}

func TestOperations(t *testing.T) {
	f := newFakeHA(t)
	c := connected(t, f)
	clearEntityCache()
	f.setState("sensor.example_temperature", "21.5", object{"friendly_name": "Temperature", "unit_of_measurement": "°C"})
	f.setState("light.example_lamp", "on", nil)
	f.addCalendar("calendar.example_waste", 7)
	f.addCalendar("calendar.example_holidays", 0)
	f.registries["config/entity_registry/list"] = []object{{"entity_id": "sensor.example_temperature", "device_id": "d1"}}
	f.registries["config/device_registry/list"] = []object{
		{"id": "d1", "name": "Heater", "model": "T-9", "area_id": "cellar"},
		{"id": "d2", "name": "Old", "disabled_by": "user"},
		{"id": "d3", "name": "Washer", "model": "W-1"},
	}
	f.registries["config/area_registry/list"] = []object{
		{"area_id": "attic", "name": "Attic"},
		{"area_id": "kitchen", "name": "Kitchen", "floor_id": "ground"},
		{"area_id": "cellar", "name": "Cellar", "floor_id": "below"},
	}
	f.registries["config/floor_registry/list"] = []object{
		{"floor_id": "ground", "name": "Ground floor", "level": 0},
		{"floor_id": "below", "name": "Basement", "level": -1},
	}
	insert[row.Asset](t, c, db.Set{"kind": "device", "name": "washer", "slug": "washer", "qr_slug": "washer-qr",
		"warranty_source": "manual", "show_on_emergency": false, "model": "W-1"})

	run := func(name string, query map[string]string) any {
		t.Helper()
		out, err := integration().Operations[name](t.Context(), c, connectionTo(f), query)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	found := run("entities", map[string]string{"q": "temp", "limit": "1"}).(contract.ListEntitiesResponse)
	if found.Total != 1 || found.Items[0].Name != "Temperature" || or(found.Items[0].Area) != "Cellar" ||
		or(found.Items[0].Unit) != "°C" {
		t.Errorf("entities %+v", found)
	}
	if lights := run("entities", map[string]string{"domain": "light"}).(contract.ListEntitiesResponse); lights.Total != 1 {
		t.Errorf("lights %+v", lights)
	}
	services := run("notify-services", nil).(contract.ListNotifyServicesResponse)
	if !slices.Equal(services.Items, []string{"mobile_app_example_phone", "notify"}) {
		t.Errorf("notify services %v", services.Items)
	}
	calendars := run("calendars", nil).(contract.ListCalendarsResponse)
	if len(calendars.Items) != 2 || calendars.Items[0].Capabilities.Create || !calendars.Items[1].Capabilities.Update {
		t.Errorf("calendars %+v", calendars.Items)
	}
	devices := run("devices", nil).(contract.ListDevicesResponse)
	if len(devices.Items) != 1 || devices.Items[0].Name != "Heater" || or(devices.Items[0].Area) != "Cellar" {
		t.Errorf("devices %+v", devices.Items)
	}
	listed := func() (out []string) {
		for _, a := range run("areas", nil).([]contract.ProviderArea) {
			out = append(out, a.Name+"/"+or(a.Floor))
		}
		return out
	}
	if got := listed(); !slices.Equal(got, []string{"Cellar/Basement", "Kitchen/Ground floor", "Attic/"}) {
		t.Errorf("areas %v", got)
	}
	delete(f.registries, "config/floor_registry/list")
	if got := listed(); !slices.Equal(got, []string{"Attic/", "Cellar/", "Kitchen/"}) {
		t.Errorf("areas without floors %v", got)
	}
	// Authentication first, then the one command of the connection.
	f.commands = nil
	if _, err := clientOf(t, connectionTo(f)).areaRegistry(t.Context()); err != nil {
		t.Fatal(err)
	}
	if f.commands[0]["type"] != "auth" || f.commands[1]["id"] != float64(1) {
		t.Errorf("messages %v", f.commands)
	}

	result := integration().Test(t.Context(), connectionTo(f))
	if !result.OK || result.Info["locationName"] != "Example Home" || result.Info["timeZone"] != "Europe/Zurich" {
		t.Errorf("test %+v", result)
	}
}

func or(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func TestDeliver(t *testing.T) {
	f := newFakeHA(t)
	c := connected(t, f)
	user := insert[row.User](t, c, db.Set{"username": "alex", "password_hash": "-", "role": "member", "locale": "en",
		"ownership_bps": 0})
	for _, target := range []string{"mobile_app_example_phone", "mobile_app_gone"} {
		insert[row.NotificationTarget](t, c, db.Set{"user_id": user.ID,
			"channel": contract.NotificationTargetChannelHANotify, "target": target, "enabled": true})
	}
	notification := core.DeliverableNotification{ID: "n1", Kind: "due", TitleKey: "notification_due",
		Params: map[string]any{"title": "Filter", "date": "2026-06-15"}, URL: new("/tasks/t1")}
	deliver := func(targets []string) []core.DeliveryOutcome {
		t.Helper()
		out, err := channel{}.Deliver(t.Context(), c, notification, core.Recipient{ID: user.ID, Locale: "en"}, nil, targets)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	want := []core.DeliveryOutcome{{Status: "sent", Target: "mobile_app_example_phone"},
		{Status: "failed", Target: "mobile_app_gone", Error: "bad_request"}}
	if got := deliver(nil); !slices.Equal(got, want) {
		t.Errorf("outcomes %+v", got)
	}
	if got := deliver([]string{"mobile_app_gone"}); !slices.Equal(got, want[1:]) {
		t.Errorf("outcomes of one target %+v", got)
	}
	data := f.services[0]["data"].(object)["data"].(object)
	if data["url"] != "https://app.example.org/tasks/t1" {
		t.Errorf("link %v", data["url"])
	}
}

func TestCalendarSession(t *testing.T) {
	override(t, &retryPause, time.Millisecond)
	f := newFakeHA(t)
	f.addCalendar("calendar.example_household", 7)
	t.Setenv("ORIGIN", "")
	provider := calendarProvider{}
	open := func(calendar string) (core.CalendarSession, error) {
		return provider.Open(t.Context(), connectionTo(f), calendar)
	}

	_, err := open("sensor.example_temperature")
	wantCode(t, err, "not_found")
	_, err = open("calendar.example_gone")
	wantCode(t, err, "not_found")
	f.timeZone = "Nowhere/Town"
	_, err = open("calendar.example_household")
	wantCode(t, err, "invalid_response")
	f.timeZone = "Europe/Zurich"

	session, err := open("calendar.example_household")
	if err != nil {
		t.Fatal(err)
	}
	if session.Name() != "Name of calendar.example_household" || !session.Capabilities().Delete {
		t.Errorf("%s %+v", session.Name(), session.Capabilities())
	}
	allDay := core.CalendarItem{Ref: "task-1", Summary: "Filter", Path: "/tasks/1",
		When: core.ItemWhen{AllDay: true, StartDate: "2026-06-20", EndDate: "2026-06-21"}}
	timed := core.CalendarItem{Ref: "appointment-2", Summary: "Visit", Location: new("Cellar"), Path: "/appointments/2",
		When: core.ItemWhen{StartsAt: testNow, EndsAt: testNow}}
	for _, item := range []core.CalendarItem{allDay, timed} {
		if uid, err := session.Create(t.Context(), item); err != nil || uid != nil {
			t.Fatal(uid, err)
		}
	}
	events := f.events["calendar.example_household"]
	if events[0]["start"].(object)["date"] != "2026-06-20" || events[0]["end"].(object)["date"] != "2026-06-21" ||
		events[0]["description"] != "https://app.example.org/tasks/1\n\nhw-ref: task-1@sync.hauswart" {
		t.Errorf("all day %v", events[0])
	}
	// Wall-clock time in the zone of Home Assistant, at least a second long.
	if events[1]["start"].(object)["dateTime"] != "2026-06-15T12:00:00" ||
		events[1]["end"].(object)["dateTime"] != "2026-06-15T12:00:01" || events[1]["location"] != "Cellar" {
		t.Errorf("timed %v", events[1])
	}

	// A passing failure is tried again.
	f.fails["calendars/"] = []int{503, 503}
	listed, err := session.ListEvents(t.Context(), testNow, testNow+30*86_400_000)
	if err != nil || len(listed) != 2 || or(listed[0].UID) != "uid-1" || or(listed[0].Ref) != "task-1" {
		t.Fatal(listed, err)
	}

	allDay.Summary = "Filter changed"
	if err := session.Update(t.Context(), "uid-1", allDay); err != nil {
		t.Fatal(err)
	}
	if got := f.events["calendar.example_household"][0]["summary"]; got != "Filter changed" {
		t.Errorf("summary %v", got)
	}
	if err := session.Delete(t.Context(), "uid-2"); err != nil {
		t.Fatal(err)
	}
	// Refused because it is gone, which only the list tells; refused while it is there stays a refusal.
	wantCode(t, session.Delete(t.Context(), "uid-2"), "not_found")
	wantCode(t, session.Update(t.Context(), "uid-2", allDay), "not_found")
	f.commandFails["calendar/event/delete"] = []string{"failed"}
	wantCode(t, session.Delete(t.Context(), "uid-1"), "bad_request")
}

func TestSweep(t *testing.T) {
	f := newFakeHA(t)
	c := connected(t, f)
	t.Cleanup(Register())
	t.Cleanup(func() {
		clock.Set(0)
		connectionChanged.Store(false)
		clear(lastSynced)
	})
	var wanted []time.Duration
	t.Cleanup(Wanted.On(func(_ *app.Ctx, pause time.Duration) error {
		wanted = append(wanted, pause)
		return nil
	}))

	asset := insert[row.Asset](t, c, db.Set{"kind": "device", "name": "Boiler", "slug": "boiler", "qr_slug": "boiler-qr",
		"warranty_source": "manual", "show_on_emergency": false})
	insert[row.AssetHint](t, c, db.Set{"asset_id": asset.ID, "title": "Refill", "body_md": "", "kind": "info",
		"pinned": false, "sort_order": 0, "guest_visible": false, "reaction": map[string]any{"type": "signal_change",
			"entityId": "sensor.example_level", "toState": "low", "notify": "all"}})
	insert[row.Task](t, c, db.Set{"title": "Put the paper out", "description_md": "", "category": "other",
		"priority": "normal", "assign_mode": "none", "assignee_user_ids": []string{}, "rotation_order": []string{},
		"rotation_strategy": "round_robin", "notify_mode": "assignee", "grace_days": 0, "source": "manual",
		"trigger": map[string]any{"v": 1, "type": "ha_calendar", "entityId": "calendar.example_waste",
			"summaryMatch": "paper", "offsetDays": 0}})
	f.setState("sensor.example_level", "ok", nil)
	f.addCalendar("calendar.example_waste", 0,
		object{"summary": "Paper collection", "start": object{"date": "2026-06-20"}, "end": object{"date": "2026-06-21"}},
		object{"summary": "Paper, written by us", "start": object{"date": "2026-06-22"}, "end": object{"date": "2026-06-23"},
			"description": core.MarkerLine("task-1")},
		object{"summary": "Glass", "start": object{"date": "2026-06-24"}, "end": object{"date": "2026-06-25"}})

	sweep := func(after time.Duration) {
		t.Helper()
		clock.Set(testNow + after.Milliseconds())
		if err := Sweep(t.Context(), app.New(c.DB, clock.Now())); err != nil {
			t.Fatal(err)
		}
	}
	connection := func() row.Connection {
		t.Helper()
		found, err := core.ConnectionOf(c, kind, nil)
		if err != nil || found == nil {
			t.Fatal(found, err)
		}
		return *found
	}

	sweep(0)
	signals, err := db.List[row.Signal](c.DB, "")
	if err != nil || len(signals) != 1 || or(signals[0].Text) != "ok" || signals[0].Source != signalSource {
		t.Fatal(signals, err)
	}
	days, err := db.List[row.ExternalDate](c.DB, "")
	if err != nil || len(days) != 1 || days[0].Date != "2026-06-20" || days[0].Title != "Paper collection" {
		t.Fatal(days, err)
	}
	if connection().Status != "ok" {
		t.Errorf("status %s", connection().Status)
	}

	// The calendar was read just now and is left alone; the states are read every time.
	sweep(time.Minute)
	if f.seen("GET /api/calendars/") != 1 || f.seen("GET /api/states") != 2 {
		t.Errorf("requests %v", f.requests)
	}

	f.fails["states"] = []int{500}
	sweep(2 * time.Minute)
	if got := connection(); got.ConsecutiveFailures != 1 || or(got.LastError) != "server" {
		t.Errorf("health %d %s", got.ConsecutiveFailures, or(got.LastError))
	}
	requests := len(f.requests)
	sweep(2*time.Minute + time.Second)
	if len(f.requests) != requests {
		t.Errorf("read while backing off: %v", f.requests[requests:])
	}

	// A saved connection is read at once, calendars included, whatever the back-off says.
	if err := core.OnConnectionChanged.Emit(c, kind); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(wanted, []time.Duration{kick}) {
		t.Errorf("wanted %v", wanted)
	}
	sweep(2*time.Minute + 2*time.Second)
	if f.seen("GET /api/calendars/") != 2 || connection().ConsecutiveFailures != 0 {
		t.Errorf("requests %v", f.requests)
	}
}
