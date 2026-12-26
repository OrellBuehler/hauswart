package api

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpNotificationsList, core.ListNotifications)
	read(contract.OpNotificationsUnreadCount, func(c *app.Ctx) (contract.UnreadCountResponse, error) {
		n, err := core.UnreadCount(c)
		return contract.UnreadCountResponse{Count: n}, err
	})
	read(contract.OpNotificationsReadAll, func(c *app.Ctx) (contract.ReadAllResponse, error) {
		n, err := core.MarkAllRead(c)
		return contract.ReadAllResponse{Updated: n}, err
	})
	bind(contract.OpNotificationsRead, func(r *Req[contract.NotificationIDParams, none, none]) (contract.Notification, error) {
		return core.MarkRead(r.Ctx, r.Params.ID)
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
