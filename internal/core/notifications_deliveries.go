package core

import (
	"context"
	"encoding/json/v2"
	"errors"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	maxDeliveryAttempts = 3
	// A held-back or failed notification older than this is not sent any more.
	deliveryExpiryMS    = 24 * 60 * 60 * 1000
	deliveryRetryBaseMS = 2 * 60 * 1000
	deliveryRetentionMS = 90 * 24 * 60 * 60 * 1000
)

// actionableKinds offer a "done" button: they are about one occurrence of a task.
var actionableKinds = []string{"prep", "due_soon", "due", "overdue"}

// inQuietHours: whether now falls into start..end (HH:MM, local time). The window may wrap midnight; the start is inside,
// the end outside. A missing bound or two equal ones are never quiet.
func inQuietHours(now int64, zone string, start, end *string) bool {
	from, to := or(start, ""), or(end, "")
	if from == "" || to == "" || from == to {
		return false
	}
	at := dates.LocalTime(zone, now)
	if from < to {
		return at >= from && at < to
	}
	return at >= from || at < to
}

func deliverableOf(n row.Notification, occurrence *string) (DeliverableNotification, error) {
	out := DeliverableNotification{ID: n.ID, UserID: n.UserID, Kind: n.Kind, TaskID: n.TaskID, TitleKey: n.TitleKey, URL: n.URL,
		CreatedAt: n.CreatedAt, OccurrenceKey: occurrence}
	err := json.Unmarshal(n.Params, &out.Params)
	return out, err
}

func runChannel(ctx context.Context, c *app.Ctx, name string, channel NotificationChannel, n DeliverableNotification,
	to Recipient, actions []ChannelAction, targets []string) []DeliveryOutcome {
	outcomes, err := channel.Deliver(ctx, c, n, to, actions, targets)
	if err == nil {
		return outcomes
	}
	// Channel and kind of error only: addresses and message texts are household data.
	logs.Error("notifications.channel_failed", err, "channel", name)
	code := "Error"
	var named interface{ Kind() string }
	if errors.As(err, &named) {
		code = named.Kind()
	}
	return []DeliveryOutcome{{Status: "failed", Error: code}}
}

// attemptDelivery is one try through one channel; it stores a row per target that was addressed.
func attemptDelivery(ctx context.Context, c *app.Ctx, name string, channel NotificationChannel, n DeliverableNotification,
	to Recipient, attempts int64, targets []string) error {
	var token, hash string
	actions := []ChannelAction{}
	if slices.Contains(actionableKinds, n.Kind) && filled(n.TaskID) != nil {
		token, hash = mintActionToken()
		actions = append(actions, ChannelAction{ID: token, Kind: "complete"})
	}
	for _, o := range runChannel(ctx, c, name, channel, n, to, actions, targets) {
		if o.Status == "skipped" {
			continue
		}
		set := db.Set{"notification_id": n.ID, "user_id": to.ID, "channel": name, "target": o.Target, "status": o.Status,
			"error_code": filled(&o.Error), "attempts": attempts, "occurrence_key": n.OccurrenceKey, "sent_at": c.Instant()}
		if o.Status == "sent" && hash != "" {
			set["action_token_hash"], set["action_expires_at"] = hash, c.Now+actionTokenTTLMS
		}
		if _, err := db.Insert[row.NotificationDelivery](c.DB, set); err != nil {
			return err
		}
	}
	return nil
}

// deliverToChannels sends a stored notification out, never inside a transaction. Who turned push off or does not want this
// kind gets nothing outside the app; in their quiet hours it is held back for retryDeliveries.
func deliverToChannels(ctx context.Context, c *app.Ctx, n DeliverableNotification, to []Recipient) error {
	names := NotificationChannels.Names()
	if len(names) == 0 {
		return nil
	}
	zone := config.TimeZone()
	for _, person := range to {
		prefs, err := notificationPrefs(c, person.ID)
		if err != nil {
			return err
		}
		if !prefs.PushEnabled || !slices.Contains(prefs.PushStages, n.Kind) {
			continue
		}
		quiet := inQuietHours(c.Now, zone, prefs.QuietStart, prefs.QuietEnd)
		for _, name := range names {
			channel, ok := NotificationChannels.Get(name)
			if !ok {
				continue
			}
			if quiet {
				_, err = db.Insert[row.NotificationDelivery](c.DB, db.Set{"notification_id": n.ID, "user_id": person.ID,
					"channel": name, "target": "", "status": "deferred", "attempts": 0, "occurrence_key": n.OccurrenceKey,
					"sent_at": c.Instant()})
			} else {
				err = attemptDelivery(ctx, c, name, channel, n, person, 1, nil)
			}
			if err != nil {
				return err
			}
		}
	}
	return nil
}

// notifyPerson stores a notification for one person and sends it outside the app; false when they had it already.
func notifyPerson(ctx context.Context, c *app.Ctx, n NewNotification, to Recipient) (bool, error) {
	n.UserID = &to.ID
	made, err := createNotification(c, n)
	if err != nil || made == nil {
		return false, err
	}
	deliverable, err := deliverableOf(*made, nil)
	if err != nil {
		return true, err
	}
	return true, deliverToChannels(ctx, c, deliverable, []Recipient{to})
}

// pruneDeliveries drops delivery rows, and with them their used or expired tokens, after 90 days.
func pruneDeliveries(c *app.Ctx) (int64, error) {
	return db.Delete[row.NotificationDelivery](c.DB, "WHERE sent_at < ?", c.Now-deliveryRetentionMS)
}

// retryDeliveries works through held-back deliveries whose quiet hours are over and failed ones with attempts left (2, 4
// minutes apart). What is stale is dropped: older than a day, read, or about an occurrence that was settled meanwhile.
func retryDeliveries(ctx context.Context, c *app.Ctx) (sent, skipped, retried int64, err error) {
	rows, err := db.List[row.NotificationDelivery](c.DB, "WHERE status = 'deferred' OR (status = 'failed' AND attempts <= ?)",
		maxDeliveryAttempts-1)
	if err != nil {
		return
	}
	zone := config.TimeZone()
	for _, r := range rows {
		deferred := r.Status == "deferred"
		age := c.Now - int64(r.SentAt)
		if !deferred && age < deliveryRetryBaseMS<<(r.Attempts-1) {
			continue
		}
		channel, ok := NotificationChannels.Get(r.Channel)
		if !ok {
			continue
		}
		drop, n, person, err := retryable(c, r, age)
		if err != nil {
			return sent, skipped, retried, err
		}
		if drop != "" {
			if _, err := db.Update[row.NotificationDelivery](c.DB, db.Set{"status": "skipped", "error_code": drop},
				"WHERE id = ?", r.ID); err != nil {
				return sent, skipped, retried, err
			}
			skipped++
			continue
		}
		prefs, err := notificationPrefs(c, person.ID)
		if err != nil {
			return sent, skipped, retried, err
		}
		if deferred && inQuietHours(c.Now, zone, prefs.QuietStart, prefs.QuietEnd) {
			continue
		}
		if _, err := db.Delete[row.NotificationDelivery](c.DB, "WHERE id = ?", r.ID); err != nil {
			return sent, skipped, retried, err
		}
		var targets []string
		if !deferred && r.Target != "" {
			targets = []string{r.Target}
		}
		if err := attemptDelivery(ctx, c, r.Channel, channel, n, person, r.Attempts+1, targets); err != nil {
			return sent, skipped, retried, err
		}
		if deferred {
			sent++
		} else {
			retried++
		}
	}
	return sent, skipped, retried, nil
}

// retryable is what a delivery sends and to whom, or the code it is dropped with.
func retryable(c *app.Ctx, r row.NotificationDelivery, age int64) (drop string, n DeliverableNotification, to Recipient, err error) {
	if age > deliveryExpiryMS {
		return "expired", n, to, nil
	}
	stored, err := db.Get[row.Notification](c.DB, r.NotificationID)
	if err != nil || stored == nil || stored.ReadAt != nil {
		return "read", n, to, err
	}
	if slices.Contains(actionableKinds, stored.Kind) && filled(stored.TaskID) != nil {
		state, err := db.Find[row.TaskState](c.DB, "WHERE task_id = ?", *stored.TaskID)
		if err != nil || state == nil || filled(r.OccurrenceKey) != nil && state.OccurrenceKey != *r.OccurrenceKey {
			return "stale", n, to, err
		}
	}
	person, err := db.QueryOne[Recipient](c.DB, "SELECT id, locale FROM users WHERE id = ?", r.UserID)
	if err != nil || person == nil {
		return "no_recipient", n, to, err
	}
	prefs, err := notificationPrefs(c, person.ID)
	if err != nil || !prefs.PushEnabled {
		return "push_off", n, to, err
	}
	n, err = deliverableOf(*stored, r.OccurrenceKey)
	return "", n, *person, err
}
