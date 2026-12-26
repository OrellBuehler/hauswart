package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpServiceLogList, core.ListServiceLog)
	listOf(contract.OpAssetServiceLogList, core.ListAssetServiceLog)
	bind(contract.OpAssetServiceLogCreate, func(r *Req[contract.IDParams, none, contract.CreateServiceLogRequest]) (contract.ServiceLogEntry, error) {
		return core.CreateServiceLogEntry(r.Context(), r.Ctx, r.Params.ID, r.Body)
	})
	bind(contract.OpAssetServiceLogGet, func(r *Req[contract.ServiceLogParams, none, none]) (contract.ServiceLogEntry, error) {
		return core.GetServiceLogEntry(r.Ctx, r.Params.ID, r.Params.EntryID)
	})
	bind(contract.OpAssetServiceLogUpdate, func(r *Req[contract.ServiceLogParams, none, contract.UpdateServiceLogRequest]) (contract.ServiceLogEntry, error) {
		return core.UpdateServiceLogEntry(r.Context(), r.Ctx, r.Params.ID, r.Params.EntryID, r.Body)
	})
	bind(contract.OpAssetServiceLogDelete, func(r *Req[contract.ServiceLogParams, none, none]) (none, error) {
		return none{}, core.DeleteServiceLogEntry(r.Context(), r.Ctx, r.Params.ID, r.Params.EntryID)
	})

	list(contract.OpWarrantiesList, core.ListWarranties)
}
