package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// notificationPrefs are a person's, or the defaults when they never saved any.
func notificationPrefs(c *app.Ctx, userID string) (row.NotificationPref, error) {
	p, err := db.Find[row.NotificationPref](c.DB, "WHERE user_id = ?", userID)
	if err != nil || p != nil {
		return or(p, row.NotificationPref{}), err
	}
	return row.NotificationPref{UserID: userID, PushEnabled: true, PushStages: slices.Clone(contract.DefaultPushStages)}, nil
}

func notificationSettings(c *app.Ctx, userID string) (out contract.NotificationSettings, err error) {
	p, err := notificationPrefs(c, userID)
	if err != nil {
		return out, err
	}
	out = wire[contract.NotificationSettings](p, "Targets")
	targets, err := db.List[row.NotificationTarget](c.DB, "WHERE user_id = ? ORDER BY channel, target", userID)
	out.Targets = mapSlice(targets, func(t row.NotificationTarget) contract.NotificationTarget {
		return wire[contract.NotificationTarget](t)
	})
	return out, err
}

// NotificationSettings are the caller's preferences and targets.
func NotificationSettings(c *app.Ctx) (contract.NotificationSettings, error) {
	return notificationSettings(c, c.User.ID)
}

// EnabledTargets are the person's targets of a channel that are switched on.
func EnabledTargets(c *app.Ctx, userID, channel string) ([]string, error) {
	return db.Query[string](c.DB, "SELECT target FROM notification_targets WHERE user_id = ? AND channel = ? AND enabled = 1"+
		" ORDER BY target", userID, channel)
}

// SaveNotificationSettings replaces the caller's preferences and targets in one go. A stage the client does not know
// stays as it is saved, or saving in an older app would switch it off.
func SaveNotificationSettings(c *app.Ctx, in contract.NotificationSettingsPutRequest) (contract.NotificationSettings, error) {
	userID := c.User.ID
	err := c.Tx(func() error {
		saved, err := notificationPrefs(c, userID)
		if err != nil {
			return err
		}
		known := in.KnownStages
		if known == nil {
			known = contract.FirstPushStages
		}
		kept := slices.DeleteFunc(saved.PushStages, func(s string) bool {
			return slices.Contains(known, s) || slices.Contains(in.PushStages, s)
		})
		set := db.From(in, "targets", "knownStages")
		set["user_id"], set["quiet_start"], set["quiet_end"] = userID, in.QuietStart, in.QuietEnd
		set["push_stages"] = append(slices.Clone(in.PushStages), kept...)
		if _, err := db.InsertOr[row.NotificationPref](c.DB, set, "ON CONFLICT(user_id) DO UPDATE SET"+
			" push_enabled = excluded.push_enabled, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end,"+
			" push_stages = excluded.push_stages, updated_at = excluded.updated_at"); err != nil {
			return err
		}
		if _, err := db.Delete[row.NotificationTarget](c.DB, "WHERE user_id = ?", userID); err != nil {
			return err
		}
		for _, t := range in.Targets {
			set := db.From(t)
			set["user_id"] = userID
			if _, err := db.Insert[row.NotificationTarget](c.DB, set); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return contract.NotificationSettings{}, err
	}
	return notificationSettings(c, userID)
}
