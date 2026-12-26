package core

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func vehicleKindOf(c *app.Ctx, assetID string) (string, error) {
	kind, err := db.QueryOne[string](c.DB, "SELECT kind FROM assets WHERE id = ?", assetID)
	if err != nil || kind == nil {
		return "", orNotFound(err, "Asset")
	}
	return *kind, nil
}

// assertVehicleForRead is the rule for everything under `/assets/{id}` that only a vehicle has: a read of an asset that
// is no vehicle is a 404, like a missing asset, as there is nothing of the sort to show.
func assertVehicleForRead(c *app.Ctx, assetID string) error {
	kind, err := vehicleKindOf(c, assetID)
	if err == nil && kind != kindVehicle {
		return app.NotFound("Vehicle")
	}
	return err
}

// assertVehicleForWrite: a write to an asset that is no vehicle is a 400, the request is well formed but asks that asset
// for something it cannot have.
func assertVehicleForWrite(c *app.Ctx, assetID, what string) error {
	kind, err := vehicleKindOf(c, assetID)
	if err == nil && kind != kindVehicle {
		return app.Invalid("Only vehicles have " + what)
	}
	return err
}

// storedVehicleData is what an asset holds that only a vehicle can have, in words. Saved details count when they say
// something; fuel log entries are not listed, as each is also an odometer reading that cannot be deleted on its own.
func storedVehicleData(c *app.Ctx, assetID string) ([]string, error) {
	held, err := db.Query[string](c.DB, `
		SELECT word FROM (
			SELECT 1 n, 'saved details' word FROM vehicle_details WHERE asset_id = ?1 AND (odometer_unit <> 'km'
				OR plate IS NOT NULL OR vin IS NOT NULL OR registration_number IS NOT NULL OR first_registration IS NOT NULL
				OR fuel_type IS NOT NULL OR tire_size_summer IS NOT NULL OR tire_size_winter IS NOT NULL OR location IS NOT NULL
				OR notes IS NOT NULL)
			UNION ALL SELECT 2, 'odometer readings' WHERE EXISTS (SELECT 1 FROM odometer_readings WHERE asset_id = ?1)
			UNION ALL SELECT 3, 'tire sets' WHERE EXISTS (SELECT 1 FROM tire_sets WHERE asset_id = ?1)
			UNION ALL SELECT 4, '3D model' WHERE EXISTS (SELECT 1 FROM vehicle_models WHERE asset_id = ?1)
			UNION ALL SELECT 5, 'accessories' WHERE EXISTS (SELECT 1 FROM assets WHERE parent_asset_id = ?1)
		) ORDER BY n`, assetID)
	return held, err
}

// The order of readings in time: by date, then by when they were entered.
const (
	newestReading = " ORDER BY date DESC, created_at DESC, rowid DESC"
	oldestReading = " ORDER BY date, created_at, rowid"
)

// odometerUnitOf is the unit a vehicle's odometer counts in; kilometres until its details say otherwise.
func odometerUnitOf(c *app.Ctx, assetID string) (string, error) {
	unit, err := db.Value[string](c.DB, "SELECT odometer_unit FROM vehicle_details WHERE asset_id = ?", assetID)
	if unit == "" {
		unit = contract.OdometerUnitKm
	}
	return unit, err
}

// readingOnOrBefore is what the odometer showed as of that day, nil without a reading up to it.
func readingOnOrBefore(c *app.Ctx, assetID, date string) (*row.OdometerReading, error) {
	return db.Find[row.OdometerReading](c.DB, "WHERE asset_id = ? AND date <= ?"+newestReading, assetID, date)
}

// odometerSummary is the newest reading with its unit, as lists and details show it.
func odometerSummary(c *app.Ctx, assetID, unit string) (*contract.OdometerSummary, error) {
	r, err := db.Find[row.OdometerReading](c.DB, "WHERE asset_id = ?"+newestReading, assetID)
	if err != nil || r == nil {
		return nil, err
	}
	return &contract.OdometerSummary{Value: r.Value, Date: r.Date, Unit: unit}, nil
}

// vehicleSummaries are the plate and newest odometer reading by asset id; one small query per vehicle (there are few).
func vehicleSummaries(c *app.Ctx, assetIDs []string) (map[string]contract.VehicleSummary, error) {
	details, err := db.List[row.VehicleDetail](c.DB, "WHERE asset_id IN (?)", db.In(assetIDs))
	if err != nil {
		return nil, err
	}
	byAsset := byID(details, func(d row.VehicleDetail) string { return d.AssetID })
	out := make(map[string]contract.VehicleSummary, len(assetIDs))
	for _, id := range assetIDs {
		d, saved := byAsset[id]
		if !saved {
			d.OdometerUnit = contract.OdometerUnitKm
		}
		odometer, err := odometerSummary(c, id, d.OdometerUnit)
		if err != nil {
			return nil, err
		}
		out[id] = contract.VehicleSummary{Plate: d.Plate, Odometer: odometer}
	}
	return out, nil
}

// vehiclesWithPlateLike are the vehicles whose plate contains the text: case, spaces, dots, dashes and other punctuation
// do not matter. Compared here and not in SQL, which could only strip the characters it was told about.
func vehiclesWithPlateLike(c *app.Ctx, text string) ([]string, error) {
	wanted := codeKey(text)
	if wanted == "" {
		return nil, nil
	}
	type plate struct{ AssetID, Plate string }
	plates, err := db.Query[plate](c.DB, "SELECT asset_id, plate FROM vehicle_details WHERE plate IS NOT NULL")
	var ids []string
	for _, p := range plates {
		if strings.Contains(codeKey(p.Plate), wanted) {
			ids = append(ids, p.AssetID)
		}
	}
	return ids, err
}

// vehicleRecord is the details of a vehicle, with the defaults for one that were never saved.
func vehicleRecord(c *app.Ctx, assetID string) (out contract.Vehicle, err error) {
	d, err := db.Find[row.VehicleDetail](c.DB, "WHERE asset_id = ?", assetID)
	if err != nil {
		return out, err
	}
	if d != nil {
		out = wire[contract.Vehicle](*d, "NotesHTML", "Odometer", "Model")
	} else {
		out = contract.Vehicle{AssetID: assetID, OdometerUnit: contract.OdometerUnitKm}
	}
	if out.Odometer, err = odometerSummary(c, assetID, out.OdometerUnit); err != nil {
		return out, err
	}
	model, err := db.QueryOne[contract.VehicleModelSummary](c.DB,
		"SELECT filename, size, updated_at FROM vehicle_models WHERE asset_id = ?", assetID)
	out.Model = schema.Maybe(model)
	return out, err
}

// getVehicle: an asset that is no vehicle has no details (404).
func getVehicle(c *app.Ctx, assetID string) (contract.Vehicle, error) {
	if err := assertVehicleForRead(c, assetID); err != nil {
		return contract.Vehicle{}, err
	}
	return vehicleRecord(c, assetID)
}

// putVehicle replaces the details (what the request leaves out is cleared). A new odometer unit relabels the readings
// and the signal, it does not convert them.
func putVehicle(c *app.Ctx, assetID string, in contract.PutVehicleRequest) (out contract.Vehicle, err error) {
	err = c.Tx(func() error {
		if err := assertVehicleForWrite(c, assetID, "these details"); err != nil {
			return err
		}
		before, err := db.Find[row.VehicleDetail](c.DB, "WHERE asset_id = ?", assetID)
		if err != nil {
			return err
		}
		unit, book := contract.OdometerUnitKm, (*string)(nil)
		if before != nil {
			unit, book = before.OdometerUnit, before.CostBookID
		}
		// The book the vehicle has already may have been archived since; any other has to be open.
		if id := in.CostBookID.V; id != nil && !same(id, book) {
			if _, err := requireOpenCostBook(c, *id, "costBookId"); err != nil {
				return err
			}
		}
		set := db.Set{
			"asset_id": assetID, "plate": in.Plate.V, "vin": in.VIN.V, "registration_number": in.RegistrationNumber.V,
			"first_registration": in.FirstRegistration.V, "fuel_type": in.FuelType.V, "tire_size_summer": in.TireSizeSummer.V,
			"tire_size_winter": in.TireSizeWinter.V, "location": in.Location.V,
			"odometer_unit": or(in.OdometerUnit, contract.OdometerUnitKm), "notes": in.Notes.V, "cost_book_id": in.CostBookID.V,
			"created_at": c.Instant(), "updated_at": c.Instant(),
		}
		var changed []string
		for name := range set {
			if name != "asset_id" && name != "created_at" {
				changed = append(changed, name+" = excluded."+name)
			}
		}
		slices.Sort(changed)
		if _, err := db.InsertOr[row.VehicleDetail](c.DB, set,
			"ON CONFLICT(asset_id) DO UPDATE SET "+strings.Join(changed, ", ")); err != nil {
			return err
		}
		if set["odometer_unit"] != unit {
			if _, err := syncOdometerSignal(c, assetID); err != nil {
				return err
			}
		}
		out, err = getVehicle(c, assetID)
		return err
	})
	return out, err
}

func vehicleDetail(v contract.Vehicle, err error) (contract.Vehicle, error) {
	if err == nil {
		v.NotesHTML = noteHTML(v.Notes)
	}
	return v, err
}

func GetVehicle(c *app.Ctx, assetID string) (contract.Vehicle, error) {
	return vehicleDetail(getVehicle(c, assetID))
}

func PutVehicle(c *app.Ctx, assetID string, in contract.PutVehicleRequest) (contract.Vehicle, error) {
	return vehicleDetail(putVehicle(c, assetID, in))
}

// vehicleModelFile is the hash of the stored 3D model, nil without one.
func vehicleModelFile(c *app.Ctx, assetID string) (*string, error) {
	return db.QueryOne[string](c.DB, "SELECT sha256 FROM vehicle_models WHERE asset_id = ?", assetID)
}

// releaseModelFile sweeps the file in the background once nothing else uses it. What fails is left to the daily sweep:
// the row is gone already, so the request has succeeded.
func releaseModelFile(c *app.Ctx, sha256 string) {
	background("vehicle_models.sweep_failed", func(c *app.Ctx) error {
		_, err := sweepStoredFile(c, sha256)
		return err
	})
}

// fuelCostTitle is the title of the cost entry a fuel stop books: system text in the base language.
func fuelCostTitle(unit string, station *string) string {
	key := "fuel_log_title_fuel"
	if unit == contract.FuelUnitKWh {
		key = "fuel_log_title_charge"
	}
	title := i18n.T("de", key)
	if station != nil && *station != "" {
		title += " " + *station
	}
	return title
}
