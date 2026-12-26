package core

import (
	"context"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

const testNoon = 1781517600000 // 2026-06-15T10:00:00Z

// The recorded TypeScript tests feed readings through a provider of their own, so what the engine is handed from stored
// signals is checked here.
func TestEvaluationRemembersWhatItSaw(t *testing.T) {
	c := app.New(golden.NewDB(t).Session(), testNoon)
	read := func(value float64) {
		t.Helper()
		if _, _, err := upsertSignals(c, []SignalReading{{Key: "sensor.example_meter", Numeric: &value, Text: ptr("x"), ChangedAt: c.Now}},
			"test"); err != nil {
			t.Fatal(err)
		}
	}
	task, err := db.Insert[row.Task](c.DB, db.Set{"title": "Filter",
		"trigger": map[string]any{"v": 1, "type": "counter_delta", "entityId": "sensor.example_meter", "threshold": 50}})
	if err != nil {
		t.Fatal(err)
	}
	state := func() row.TaskState {
		t.Helper()
		if _, failed, err := EvaluateTasks(c, []string{task.ID}); err != nil || failed != 0 {
			t.Fatal(failed, err)
		}
		s, err := taskStateRow(c, task.ID)
		if err != nil || s == nil {
			t.Fatal("no state", err)
		}
		return *s
	}

	read(100)
	first := state()
	if first.CounterBaseline == nil || *first.CounterBaseline != 100 || first.Status != "ok" || first.DueSince != nil {
		t.Fatalf("first sight: %+v", first)
	}
	c.Now += 60_000
	read(160)
	due := state()
	if *due.CounterBaseline != 100 || due.Status != "due" || due.DueSince == nil || int64(*due.DueSince) != c.Now {
		t.Fatalf("after the threshold: %+v", due)
	}
	since := c.Now
	c.Now += 60_000
	if again := state(); int64(*again.DueSince) != since || again.UpdatedAt != due.UpdatedAt {
		t.Fatalf("an unchanged verdict is not rewritten: %+v", again)
	}
}

type fakeChannel struct {
	fail  bool
	calls int
}

func (f *fakeChannel) Deliver(context.Context, *app.Ctx, DeliverableNotification, Recipient, []ChannelAction, []string) ([]DeliveryOutcome, error) {
	f.calls++
	if f.fail {
		return []DeliveryOutcome{{Status: "failed", Target: "phone", Error: "unreachable"}}, nil
	}
	return []DeliveryOutcome{{Status: "sent", Target: "phone"}}, nil
}

func TestDeliveriesWaitAndRetry(t *testing.T) {
	c := app.New(golden.NewDB(t).Session(), testNoon)
	channel := &fakeChannel{}
	t.Cleanup(NotificationChannels.Register("fake", channel))
	user, err := db.Insert[row.User](c.DB, db.Set{"username": "anna", "password_hash": "x", "role": "member"})
	if err != nil {
		t.Fatal(err)
	}
	quiet := func(start, end any) {
		t.Helper()
		if _, err := db.InsertOr[row.NotificationPref](c.DB,
			db.Set{"user_id": user.ID, "push_enabled": true, "push_stages": []string{"due"}, "quiet_start": start, "quiet_end": end},
			"ON CONFLICT(user_id) DO UPDATE SET quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end"); err != nil {
			t.Fatal(err)
		}
	}
	notify := func(key string) {
		t.Helper()
		made, err := notifyPerson(t.Context(), c, NewNotification{Kind: "due", DedupeKey: key, TitleKey: "k"}, Recipient{ID: user.ID, Locale: "de"})
		if err != nil || !made {
			t.Fatal(made, err)
		}
	}
	retry := func() (sent, skipped, retried int64) {
		t.Helper()
		sent, skipped, retried, err := retryDeliveries(t.Context(), c)
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	statuses := func() []string {
		t.Helper()
		found, err := db.Query[string](c.DB, "SELECT status FROM notification_deliveries ORDER BY rowid")
		if err != nil {
			t.Fatal(err)
		}
		return found
	}

	quiet("00:00", "23:59")
	notify("held")
	if channel.calls != 0 {
		t.Fatal("sent during quiet hours")
	}
	if sent, _, _ := retry(); sent != 0 {
		t.Fatal("sent during quiet hours on retry")
	}
	quiet(nil, nil)
	if sent, _, _ := retry(); sent != 1 || channel.calls != 1 {
		t.Fatal("not sent after quiet hours", sent, channel.calls, statuses())
	}

	channel.fail = true
	notify("failing")
	if _, _, retried := retry(); retried != 0 {
		t.Fatal("retried at once")
	}
	c.Now += deliveryRetryBaseMS
	channel.fail = false
	if _, _, retried := retry(); retried != 1 {
		t.Fatal("not retried", statuses())
	}
	if got := statuses(); len(got) != 2 || got[0] != "sent" || got[1] != "sent" {
		t.Fatal(got)
	}

	channel.fail = true
	notify("stale")
	channel.fail = false
	c.Now += deliveryExpiryMS + 1
	if _, skipped, _ := retry(); skipped != 1 {
		t.Fatal("a day old delivery is dropped", statuses())
	}
}
