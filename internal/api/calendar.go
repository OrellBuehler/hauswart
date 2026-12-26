package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	bind(contract.OpCalendarFeedsList, func(r *Req[none, none, none]) (contract.Page[contract.CalendarFeed], error) {
		return core.ListCalendarFeeds(r.Ctx, r.Call.Origin())
	})
	bind(contract.OpCalendarFeedsCreate, func(r *Req[none, none, contract.CreateCalendarFeedRequest]) (contract.CalendarFeed, error) {
		return core.CreateCalendarFeed(r.Ctx, r.Body, r.Call.Origin())
	})
	bind(contract.OpCalendarFeedsUpdate, func(r *Req[contract.IDParams, none, contract.UpdateCalendarFeedRequest]) (contract.CalendarFeed, error) {
		return core.UpdateCalendarFeed(r.Ctx, r.Params.ID, r.Body, r.Call.Origin())
	})
	remove(contract.OpCalendarFeedsDelete, core.DeleteCalendarFeed)
	bind(contract.OpCalendarFeedsRotate, func(r *Req[contract.IDParams, none, none]) (contract.CalendarFeed, error) {
		return core.RotateCalendarFeed(r.Ctx, r.Params.ID, r.Call.Origin())
	})
}
