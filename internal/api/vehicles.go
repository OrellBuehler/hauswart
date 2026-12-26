package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/files"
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
		file, err := core.VehicleModelFile(r.Ctx, r.Params.ID)
		if err != nil {
			return contract.Binary{}, err
		}
		// As an attachment: the viewer reads it with fetch(), and an address opened in a tab saves it instead of showing
		// a file no browser can show. no-cache and not immutable: the address stays when the vehicle gets another model.
		return files.Answer(r.Call.R, files.Served{Mime: file.Mime, Filename: file.Filename, Disposition: "attachment",
			ETag: `"` + file.Sha256 + `"`, Cache: "no-cache", Path: file.Path})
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
