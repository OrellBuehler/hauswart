package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/row"
)

type NewNotification struct {
	UserID    *string
	Kind      string
	TaskID    *string
	DedupeKey string
	TitleKey  string
	Params    map[string]any
	URL       *string
}

// createNotification is nil when the dedupe key was used before.
func createNotification(c *app.Ctx, n NewNotification) (*row.Notification, error) {
	panic("not ported: notifications/notifications.ts")
}

// deliverToChannels sends a stored notification out; never inside a transaction.
func deliverToChannels(ctx context.Context, c *app.Ctx, n DeliverableNotification, to []Recipient) error {
	panic("not ported: notifications/deliveries.ts")
}

// notifyPerson stores and delivers; false when the person had it already.
func notifyPerson(ctx context.Context, c *app.Ctx, n NewNotification, to Recipient) (bool, error) {
	panic("not ported: notifications/deliveries.ts")
}
func pruneDeliveries(c *app.Ctx) (int64, error) { panic("not ported: notifications/deliveries.ts") }
func retryDeliveries(ctx context.Context, c *app.Ctx) (sent, skipped, retried int64, err error) {
	panic("not ported: notifications/deliveries.ts")
}

// generateNotifications writes and delivers what the task states ask for; it answers how many were created.
func generateNotifications(ctx context.Context, c *app.Ctx) (int64, error) {
	panic("not ported: notifications/generate.ts")
}

// EnabledTargets are the person's targets of a channel that are switched on.
func EnabledTargets(c *app.Ctx, userID, channel string) ([]string, error) {
	panic("not ported: notifications/settings.ts")
}
