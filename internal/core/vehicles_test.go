package core

import (
	"context"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/schema"
	"github.com/orellbuehler/hauswart/internal/vehicles"
)

func TestVehiclesAgainstTypeScript(t *testing.T) {
	t.Setenv("HAUSWART_FILES_DIR", t.TempDir())
	golden.ReplayDB(t, "testdata/vehicles.json.gz", map[string]any{
		"getVehicle":             getVehicle,
		"putVehicle":             putVehicle,
		"storedVehicleData":      storedVehicleData,
		"assertVehicleForRead":   assertVehicleForRead,
		"assertVehicleForWrite":  assertVehicleForWrite,
		"odometerUnitOf":         odometerUnitOf,
		"readingOnOrBefore":      readingOnOrBefore,
		"vehiclesWithPlateLike":  vehiclesWithPlateLike,
		"vehicleSummaries":       vehicleSummaries,
		"listReadings":           ListReadings,
		"removeReadingsOfSource": removeReadingsOfSource,
		"forgetOdometerSignal":   forgetOdometerSignal,
		"odometerSummary": func(c *app.Ctx, assetID, unit string) (*contract.OdometerSummary, error) {
			if unit == "" {
				var err error
				if unit, err = odometerUnitOf(c, assetID); err != nil {
					return nil, err
				}
			}
			return odometerSummary(c, assetID, unit)
		},
		"recordOdometer": func(c *app.Ctx, in struct {
			AssetID   string             `json:"assetId"`
			Date      string             `json:"date"`
			Source    string             `json:"source"`
			Value     float64            `json:"value"`
			SourceID  *string            `json:"sourceId"`
			Note      schema.Opt[string] `json:"note"`
			CreatedBy *string            `json:"createdBy"`
			Force     bool               `json:"force"`
		}, fields *struct {
			Date  string  `json:"date"`
			Value string  `json:"value"`
			Asset *string `json:"asset"`
		}) (contract.OdometerReading, error) {
			out := OdometerInput{AssetID: in.AssetID, Date: in.Date, Value: in.Value, Source: in.Source, SourceID: in.SourceID,
				Note: in.Note, CreatedBy: in.CreatedBy, Force: in.Force}
			if fields != nil {
				out.DateField, out.ValueField, out.AssetField = fields.Date, fields.Value, or(fields.Asset, "")
			}
			return recordOdometer(context.Background(), c, out)
		},
		"deleteOdometerReading": func(c *app.Ctx, id string) error {
			return DeleteOdometerReading(context.Background(), c, id)
		},

		"getFuelLog": getFuelLog,
		"listFuelLogs": func(c *app.Ctx, assetID string, q contract.ListFuelLogsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return listFuelLogs(c, assetID, q)
		},
		"createFuelLog": createFuelLog,
		"updateFuelLog": updateFuelLog,
		"deleteFuelLog": deleteFuelLog,
		"stretchesOf": func(c *app.Ctx, assetID string) ([]vehicles.Stretch, error) {
			h, err := GetHousehold(c)
			if err != nil {
				return nil, err
			}
			return fuelStretchesOf(c, assetID, h.Currency)
		},

		"listTireSets": func(c *app.Ctx, assetID string, q contract.ListTireSetsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return listTireSets(c, assetID, q)
		},
		"getTireSet":     getTireSet,
		"mountedTireSet": mountedTireSet,
		"createTireSet":  createTireSet,
		"updateTireSet":  updateTireSet,
		"deleteTireSet":  deleteTireSet,
		"mountTireSet":   mountTireSet,
		"measureTread":   measureTread,

		"vehicleStats": vehicleStats,

		"getVehicleModel":              GetVehicleModel,
		"modelFileOf":                  vehicleModelFile,
		"releaseModelFileInBackground": releaseModelFile,
		"deleteVehicleModel":           DeleteVehicleModel,
		"putVehicleModel": func(c *app.Ctx, assetID string, in struct {
			Bytes struct {
				Data []byte `json:"$bytes"`
			} `json:"bytes"`
			Filename string `json:"filename"`
		}) (contract.VehicleModel, error) {
			return PutVehicleModel(c, assetID, contract.PutVehicleModelRequest{
				File: &schema.File{Name: in.Filename, Bytes: in.Bytes.Data},
			})
		},
		"setVehicleModelParts": func(c *app.Ctx, assetID string, parts contract.PatchVehicleModelRequestParts) (contract.VehicleModel, error) {
			return SetVehicleModelParts(c, assetID, contract.PatchVehicleModelRequest{Parts: parts})
		},
		// vehicleModelSummary is part of the vehicle record, registerVehicleEvents is an init.
	}, "vehicleModelSummary", "registerVehicleEvents")
}
