package core

import (
	"context"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/row"
)

// storedVehicleData is what an asset holds that only a vehicle can have, in words.
func storedVehicleData(c *app.Ctx, assetID string) ([]string, error) {
	panic("not ported: vehicles/kind.ts")
}

// vehicleModelFile is the hash of the stored 3D model, nil without one.
func vehicleModelFile(c *app.Ctx, assetID string) (*string, error) {
	panic("not ported: vehicles/model.ts modelFileOf")
}

// releaseModelFile sweeps the file in the background once nothing else uses it.
func releaseModelFile(c *app.Ctx, sha256 string) {
	panic("not ported: vehicles/model.ts releaseModelFileInBackground")
}

type OdometerInput struct {
	AssetID string
	Date    string
	Value   float64
	Source  string
	// SourceID is the record the reading comes from; saving the same source and record again changes that reading.
	SourceID  *string
	Note      *string
	KeepNote  bool
	CreatedBy *string
	// Force accepts a value lower than the reading before (a replaced instrument cluster).
	Force bool
	// DateField, ValueField and AssetField are blamed in a 400; "" is date, value and the request as a whole.
	DateField, ValueField, AssetField string
}

// writeOdometer answers the reading and what changed in the signal the tasks read (settle it after the transaction).
func writeOdometer(c *app.Ctx, in OdometerInput) (row.OdometerReading, []SignalChange, error) {
	panic("not ported: vehicles/odometer.ts")
}
func removeReadingsOfSource(c *app.Ctx, source, sourceID string) ([]SignalChange, error) {
	panic("not ported: vehicles/odometer.ts")
}

// assertReadingInOrder: a reading is not lower than one before it nor higher than one after it.
func assertReadingInOrder(c *app.Ctx, assetID, date string, value float64, field string, exclude *string) error {
	panic("not ported: vehicles/odometer.ts")
}
func forgetOdometerSignal(c *app.Ctx, assetID string) error { panic("not ported: vehicles/signal.ts") }

// vehicleSummaries are the plate and newest odometer reading by asset id.
func vehicleSummaries(c *app.Ctx, assetIDs []string) (map[string]contract.VehicleSummary, error) {
	panic("not ported: vehicles/summary.ts")
}
func vehiclesWithPlateLike(c *app.Ctx, text string) ([]string, error) {
	panic("not ported: vehicles/summary.ts")
}
func readingOnOrBefore(c *app.Ctx, assetID, date string) (*row.OdometerReading, error) {
	panic("not ported: vehicles/summary.ts")
}
func odometerUnitOf(c *app.Ctx, assetID string) (string, error) {
	panic("not ported: vehicles/summary.ts")
}

// fuelCostTitle is the title of the cost entry a fuel stop books.
func fuelCostTitle(unit string, station *string) string {
	panic("not ported: vehicles/fuel-logs.ts costTitle")
}

// refreshOdometerReaders evaluates the tasks that read this vehicle's odometer and announces what became due.
func refreshOdometerReaders(ctx context.Context, c *app.Ctx, assetID string) error {
	panic("not ported: vehicles/odometer.ts")
}

// odometerAssetOfCompletion is the vehicle a completion recorded a reading for, nil if it did not.
func odometerAssetOfCompletion(c *app.Ctx, completionID string) (*string, error) {
	panic("not ported: vehicles/odometer.ts")
}
