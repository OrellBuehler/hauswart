package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	get(contract.OpVehiclesGet, core.GetVehicle)
	update(contract.OpVehiclesPut, core.PutVehicle)
	listOf(contract.OpVehicleStats, core.VehicleStats)

	listOf(contract.OpOdometerList, core.ListReadings)
	bind(contract.OpOdometerCreate, func(r *Req[contract.IDParams, none, contract.RecordOdometerRequest]) (contract.OdometerReading, error) {
		return core.RecordOdometer(r.Context(), r.Ctx, r.Params.ID, r.Body)
	})
	bind(contract.OpOdometerDelete, func(r *Req[contract.IDParams, none, none]) (none, error) {
		return none{}, core.DeleteOdometerReading(r.Context(), r.Ctx, r.Params.ID)
	})

	update(contract.OpVehicleModelPut, core.PutVehicleModel)
	get(contract.OpVehicleModelGet, core.GetVehicleModel)
	update(contract.OpVehicleModelPatch, core.SetVehicleModelParts)
	remove(contract.OpVehicleModelDelete, core.DeleteVehicleModel)
	bind(contract.OpVehicleModelFile, func(r *Req[contract.IDParams, none, none]) (contract.Binary, error) {
		return core.VehicleModelFile(r.Ctx, r.Params.ID, r.Call.R.Header.Get("If-None-Match"))
	})

	listOf(contract.OpFuelLogsList, core.ListFuelLogs)
	bind(contract.OpFuelLogsCreate, func(r *Req[contract.IDParams, none, contract.CreateFuelLogRequest]) (contract.FuelLog, error) {
		return core.CreateFuelLog(r.Context(), r.Ctx, r.Params.ID, r.Body)
	})
	get(contract.OpFuelLogsGet, core.GetFuelLog)
	bind(contract.OpFuelLogsUpdate, func(r *Req[contract.IDParams, none, contract.UpdateFuelLogRequest]) (contract.FuelLog, error) {
		return core.UpdateFuelLog(r.Context(), r.Ctx, r.Params.ID, r.Body)
	})
	bind(contract.OpFuelLogsDelete, func(r *Req[contract.IDParams, none, none]) (none, error) {
		return none{}, core.DeleteFuelLog(r.Context(), r.Ctx, r.Params.ID)
	})

	listOf(contract.OpTireSetsList, core.ListTireSets)
	update(contract.OpTireSetsCreate, core.CreateTireSet)
	get(contract.OpTireSetsGet, core.GetTireSet)
	update(contract.OpTireSetsUpdate, core.UpdateTireSet)
	bind(contract.OpTireSetsDelete, func(r *Req[contract.IDParams, none, none]) (none, error) {
		return none{}, core.DeleteTireSet(r.Context(), r.Ctx, r.Params.ID)
	})
	bind(contract.OpTireSetsMount, func(r *Req[contract.TireSetMountParams, none, contract.MountTireSetRequest]) (contract.TireSetDetail, error) {
		return core.MountTireSet(r.Context(), r.Ctx, r.Params.ID, r.Params.SetID, r.Body)
	})
	bind(contract.OpTireSetsTread, func(r *Req[contract.IDParams, none, contract.MeasureTreadRequest]) (contract.TireSetDetail, error) {
		return core.MeasureTread(r.Context(), r.Ctx, r.Params.ID, r.Body)
	})
}
