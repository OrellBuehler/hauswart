package api

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	read(contract.OpCalendarTargetsList, core.ListCalendarTargets)
	// A run that was started finishes even when the caller goes away: it is recorded as the target's health.
	bind(contract.OpCalendarTargetsCreate, func(r *Req[none, none, contract.CreateCalendarTargetRequest]) (contract.CalendarTarget, error) {
		return core.CreateCalendarTarget(context.WithoutCancel(r.Context()), r.Ctx, r.Body)
	})
	update(contract.OpCalendarTargetsUpdate, core.UpdateCalendarTarget)
	bind(contract.OpCalendarTargetsDelete, func(r *Req[contract.IDParams, contract.DeleteCalendarTargetQuery, none]) (none, error) {
		remote := r.Query.RemoveRemote != nil && *r.Query.RemoveRemote
		return none{}, core.DeleteCalendarTarget(context.WithoutCancel(r.Context()), r.Ctx, r.Params.ID, remote)
	})
	bind(contract.OpCalendarTargetsSync, func(r *Req[contract.IDParams, none, none]) (contract.CalendarSync, error) {
		return core.SyncCalendarTargetNow(context.WithoutCancel(r.Context()), r.Ctx, r.Params.ID)
	})
}
