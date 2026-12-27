package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

func TestNotificationsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/notifications.json.gz", map[string]any{
		"listNotifications": func(c *app.Ctx, userID string, q contract.ListNotificationsQuery, page contract.PaginationQuery) (any, error) {
			asUser(c, &userID)
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListNotifications(c, q)
		},
		"unreadCount": func(c *app.Ctx, userID string) (int64, error) {
			asUser(c, &userID)
			return UnreadCount(c)
		},
		"markRead": func(c *app.Ctx, userID, id string) (contract.Notification, error) {
			asUser(c, &userID)
			return MarkRead(c, id)
		},
		"markAllRead": func(c *app.Ctx, userID string) (int64, error) {
			asUser(c, &userID)
			return MarkAllRead(c)
		},
		"getPrefs":       notificationPrefs,
		"getSettings":    notificationSettings,
		"enabledTargets": EnabledTargets,
		"saveSettings": func(c *app.Ctx, userID string, in contract.NotificationSettingsPutRequest) (contract.NotificationSettings, error) {
			asUser(c, &userID)
			return SaveNotificationSettings(c, in)
		},
		"createNotification": func(c *app.Ctx, in struct {
			UserID    *string        `json:"userId"`
			Kind      string         `json:"kind"`
			TaskID    *string        `json:"taskId"`
			DedupeKey string         `json:"dedupeKey"`
			TitleKey  string         `json:"titleKey"`
			Params    map[string]any `json:"params"`
			URL       *string        `json:"url"`
		}) (*row.Notification, error) {
			return createNotification(c, NewNotification(in))
		},
		"generateNotifications": func(c *app.Ctx) (any, error) {
			n, err := generateNotifications(t.Context(), c)
			return struct {
				Created int64 `json:"created"`
			}{n}, err
		},
	})
}

func TestDoneActionAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/notification_actions.json.gz", map[string]any{"performDoneAction": PerformDoneAction},
		"hashActionToken", "mintActionToken", "parseDoneAction") // random or without a database; performDoneAction uses them
}

func TestQuietHoursAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/quiet_hours.json.gz", map[string]any{"inQuietHours": inQuietHours},
		"localMinutes") // Go compares the local HH:MM text instead
}

// recordedNotification is a DeliverableNotification as TypeScript names its fields.
type recordedNotification struct {
	ID       string         `json:"id"`
	Kind     string         `json:"kind"`
	TaskID   *string        `json:"taskId"`
	TitleKey string         `json:"titleKey"`
	Params   map[string]any `json:"params"`
}

func (n recordedNotification) deliverable() DeliverableNotification {
	return DeliverableNotification{ID: n.ID, Kind: n.Kind, TaskID: n.TaskID, TitleKey: n.TitleKey, Params: n.Params}
}

func TestNotificationTextAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/notification_text.json.gz", map[string]any{
		"pushText": func(n recordedNotification, locale string) map[string]string {
			title, message := PushText(n.deliverable(), locale)
			return map[string]string{"title": title, "message": message}
		},
		"pushTag":  func(n recordedNotification) string { return PushTag(n.deliverable()) },
		"pushPath": PushPath,
		"withTextForApps": func(row map[string]any, locale string) map[string]any {
			n := WithTextForApps(contract.Notification{TitleKey: row["titleKey"].(string),
				Params: row["paramsJson"].(map[string]any)}, locale)
			row["titleKey"], row["paramsJson"] = n.TitleKey, n.Params
			return row
		},
	})
}
