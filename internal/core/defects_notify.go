package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// NotifyNewDefect tells everybody in the household but the caller, who reported it, about a new defect. The defect is
// stored by now, so a failure here is logged and nothing else.
func NotifyNewDefect(ctx context.Context, c *app.Ctx, id, title string) {
	others, err := db.Query[Recipient](c.DB, "SELECT id, locale FROM users WHERE id != ?", c.User.ID)
	for _, person := range others {
		if _, err = notifyPerson(ctx, c, NewNotification{
			Kind: contract.NotificationKindDefect, DedupeKey: "defect:" + id + ":" + person.ID,
			TitleKey: contract.NotificationTitleKeyNotificationDefect,
			Params:   map[string]any{"author": or(c.User.DisplayName, c.User.Username), "title": title},
			URL:      ptr("/defects/" + id),
		}, person); err != nil {
			break
		}
	}
	if err != nil {
		logs.Error("defects.notification_failed", err)
	}
}
