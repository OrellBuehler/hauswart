package api

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	bind(contract.OpNotificationsList, func(r *Req[none, contract.ListNotificationsQuery, none]) (contract.Page[contract.Notification], error) {
		page, err := core.ListNotifications(r.Ctx, r.Query)
		for i := range page.Items {
			page.Items[i] = forCaller(r.Ctx, page.Items[i])
		}
		return page, err
	})
	read(contract.OpNotificationsUnreadCount, func(c *app.Ctx) (contract.UnreadCountResponse, error) {
		n, err := core.UnreadCount(c)
		return contract.UnreadCountResponse{Count: n}, err
	})
	read(contract.OpNotificationsReadAll, func(c *app.Ctx) (contract.ReadAllResponse, error) {
		n, err := core.MarkAllRead(c)
		return contract.ReadAllResponse{Updated: n}, err
	})
	bind(contract.OpNotificationsRead, func(r *Req[contract.NotificationIDParams, none, none]) (contract.Notification, error) {
		n, err := core.MarkRead(r.Ctx, r.Params.ID)
		return forCaller(r.Ctx, n), err
	})

	read(contract.OpNotificationSettingsGet, core.NotificationSettings)
	create(contract.OpNotificationSettingsPut, core.SaveNotificationSettings)

	// Only a token issued for the smart-home system may report taps; one of another kind with the scope is refused.
	create(contract.OpHAAction, func(c *app.Ctx, in contract.ActionRequest) (contract.NotificationActionResult, error) {
		if c.Principal.Token == nil || c.Principal.Token.Kind != "ha" {
			return contract.NotificationActionResult{}, app.Forbidden("This endpoint requires an API token of kind ha")
		}
		return core.PerformDoneAction(c, in.Action)
	})
}

// forCaller gives the released mobile apps the text of the message keys they would show as they are.
func forCaller(c *app.Ctx, n contract.Notification) contract.Notification {
	if t := c.Principal.Token; t != nil && t.Kind == "mobile" {
		return core.WithTextForApps(n, c.User.Locale)
	}
	return n
}
