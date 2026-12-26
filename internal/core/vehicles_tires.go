package core

import (
	"cmp"
	"context"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/vehicles"
)

const (
	tireMounted   = "mounted"
	tireUnmounted = "unmounted"
	tireMeasured  = "tread_measured"
)

func assertNotFutureDate(c *app.Ctx, date string) error {
	if date > c.Today {
		return app.InvalidField("date", "Must not be in the future")
	}
	return nil
}

func assertStorageContact(c *app.Ctx, id *string) error {
	return refer[row.Contact](c, id, "storageContactId", "Contact does not exist")
}

// tireSetDetails adds what the sets of one vehicle are shown with: their events, where they are stored and how far they
// have been driven.
func tireSetDetails(c *app.Ctx, assetID string, sets []row.TireSet) ([]contract.TireSetDetail, error) {
	ids := mapSlice(sets, func(s row.TireSet) string { return s.ID })
	events, err := db.List[row.TireSetEvent](c.DB, "WHERE tire_set_id IN (?) ORDER BY date, created_at, rowid", db.In(ids))
	if err != nil {
		return nil, err
	}
	readings, err := db.Query[vehicles.Reading](c.DB, "SELECT date, value FROM odometer_readings WHERE asset_id = ?", assetID)
	if err != nil {
		return nil, err
	}
	unit, err := odometerUnitOf(c, assetID)
	if err != nil {
		return nil, err
	}
	var contacts []string
	for _, s := range sets {
		if s.StorageContactID != nil {
			contacts = append(contacts, *s.StorageContactID)
		}
	}
	type contact struct{ ID, Name string }
	named, err := db.Query[contact](c.DB, "SELECT id, name FROM contacts WHERE id IN (?)", db.In(distinct(contacts)))
	if err != nil {
		return nil, err
	}
	names := byID(named, func(k contact) string { return k.ID })

	return mapSlice(sets, func(s row.TireSet) contract.TireSetDetail {
		set := wire[contract.TireSet](s, "TreadWarning", "AgeYears", "StorageContactName", "MountedOn", "NotesHTML",
			"Distance", "OdometerUnit")
		set.TreadWarning = vehicles.TreadWarning(s.Season, s.TreadDepthMm)
		set.AgeYears = vehicles.TireAge(s.Dot, c.Today)
		if s.StorageContactID != nil {
			if k, known := names[*s.StorageContactID]; known {
				set.StorageContactName = &k.Name
			}
		}
		out := contract.TireSetDetail{Events: []contract.TireSetEvent{}}
		var history []vehicles.TireEvent
		for _, e := range events {
			if e.TireSetID != s.ID {
				continue
			}
			if e.Kind == tireMounted && s.Mounted {
				set.MountedOn = &e.Date
			}
			history = append(history, vehicles.TireEvent{Kind: e.Kind, Date: e.Date, Odometer: e.Odometer})
			out.Events = append(out.Events, wire[contract.TireSetEvent](e))
		}
		set.Distance, set.OdometerUnit = vehicles.TireDistance(history, readings), unit
		out.TireSet = set
		return out
	}), nil
}

var tireSeasonOrder = map[string]int{
	contract.TireSeasonSummer: 0, contract.TireSeasonWinter: 1, contract.TireSeasonAllSeason: 2,
}

// compareTireSets: the mounted set first, then sets in use by season, retired ones last; newest first among equals.
func compareTireSets(a, b row.TireSet) int {
	rank := func(s row.TireSet) int {
		switch {
		case s.Mounted:
			return 0
		case s.RetiredAt == nil:
			return 1
		}
		return 2
	}
	return cmp.Or(rank(a)-rank(b), tireSeasonOrder[a.Season]-tireSeasonOrder[b.Season],
		cmp.Compare(b.CreatedAt, a.CreatedAt), cmp.Compare(a.ID, b.ID))
}

func listTireSets(c *app.Ctx, assetID string, q contract.ListTireSetsQuery) (out contract.Page[contract.TireSet], err error) {
	if err := assertVehicleForRead(c, assetID); err != nil {
		return out, err
	}
	var f db.Filter
	f.Add("asset_id = ?", assetID)
	if q.IncludeRetired == nil || !*q.IncludeRetired {
		f.Add("retired_at IS NULL")
	}
	sets, err := db.List[row.TireSet](c.DB, f.Where(), f.Args...)
	if err != nil {
		return out, err
	}
	slices.SortFunc(sets, compareTireSets)
	page, err := app.Paginate(sets, q.Cursor, q.Limit)
	if err != nil {
		return out, err
	}
	details, err := tireSetDetails(c, assetID, page.Items)
	out.Items = mapSlice(details, func(d contract.TireSetDetail) contract.TireSet { return d.TireSet })
	out.NextCursor = page.NextCursor
	return out, err
}

func tireSetRow(c *app.Ctx, id string) (row.TireSet, error) {
	s, err := db.Get[row.TireSet](c.DB, id)
	if err != nil || s == nil {
		return row.TireSet{}, orNotFound(err, "Tire set")
	}
	return *s, nil
}

func getTireSet(c *app.Ctx, id string) (contract.TireSetDetail, error) {
	s, err := tireSetRow(c, id)
	if err != nil {
		return contract.TireSetDetail{}, err
	}
	details, err := tireSetDetails(c, s.AssetID, []row.TireSet{s})
	if err != nil {
		return contract.TireSetDetail{}, err
	}
	return details[0], nil
}

// mountedTireSet is the set a vehicle is running on, nil without one.
func mountedTireSet(c *app.Ctx, assetID string) (*contract.TireSet, error) {
	sets, err := db.List[row.TireSet](c.DB, "WHERE asset_id = ? AND mounted LIMIT 1", assetID)
	if err != nil || len(sets) == 0 {
		return nil, err
	}
	details, err := tireSetDetails(c, assetID, sets)
	if err != nil {
		return nil, err
	}
	return &details[0].TireSet, nil
}

func addTireEvent(c *app.Ctx, setID, kind, date string, odometer, treadDepthMm *float64) (row.TireSetEvent, error) {
	return db.Insert[row.TireSetEvent](c.DB, db.Set{
		"tire_set_id": setID, "kind": kind, "date": date, "odometer": odometer, "tread_depth_mm": treadDepthMm,
		"created_at": c.Instant(),
	})
}

// recordTireOdometer: the odometer given with a tire change is a reading of the vehicle, under the usual rule that it
// must not be lower than the one before. The event is its source record.
func recordTireOdometer(c *app.Ctx, assetID, date string, value *float64, eventID string, userID *string) error {
	if value == nil {
		return nil
	}
	_, _, err := writeOdometer(c, OdometerInput{
		AssetID: assetID, Date: date, Value: *value, Source: contract.OdometerSourceTireChange, SourceID: &eventID,
		CreatedBy: userID, ValueField: "odometer",
	})
	return err
}

func createTireSet(c *app.Ctx, assetID string, in contract.CreateTireSetRequest) (out contract.TireSetDetail, err error) {
	err = c.Tx(func() error {
		if err := assertVehicleForWrite(c, assetID, "tire sets"); err != nil {
			return err
		}
		if err := assertStorageContact(c, in.StorageContactID.V); err != nil {
			return err
		}
		if in.TreadMeasuredOn != nil && in.TreadDepthMm == nil {
			return app.InvalidField("treadDepthMm", "Required with treadMeasuredOn")
		}
		var measuredOn *string
		if in.TreadDepthMm != nil {
			measuredOn = ptr(or(in.TreadMeasuredOn, c.Today))
			if err := assertNotFutureDate(c, *measuredOn); err != nil {
				return err
			}
		}
		set, err := db.Insert[row.TireSet](c.DB, db.Set{
			"asset_id": assetID, "season": in.Season, "brand": in.Brand.V, "model": in.Model.V, "size": in.Size.V,
			"dot": in.Dot.V, "tread_depth_mm": in.TreadDepthMm, "tread_measured_on": measuredOn,
			"storage_location": in.StorageLocation.V, "storage_contact_id": in.StorageContactID.V,
			"purchased_on": in.PurchasedOn.V, "notes": in.Notes.V, "created_at": c.Instant(),
		})
		if err != nil {
			return err
		}
		if measuredOn != nil {
			if _, err := addTireEvent(c, set.ID, tireMeasured, *measuredOn, nil, in.TreadDepthMm); err != nil {
				return err
			}
		}
		out, err = getTireSet(c, set.ID)
		return err
	})
	return out, err
}

// takeOffTireSet puts a mounted set away: the event is written, the flag cleared.
func takeOffTireSet(c *app.Ctx, setID, date string, odometer *float64) error {
	if _, err := db.Update[row.TireSet](c.DB, db.Set{"mounted": false}, "WHERE id = ?", setID); err != nil {
		return err
	}
	_, err := addTireEvent(c, setID, tireUnmounted, date, odometer, nil)
	return err
}

func updateTireSet(c *app.Ctx, id string, patch contract.UpdateTireSetRequest) (out contract.TireSetDetail, err error) {
	err = c.Tx(func() error {
		current, err := tireSetRow(c, id)
		if err != nil {
			return err
		}
		if err := assertStorageContact(c, patch.StorageContactID.V); err != nil {
			return err
		}
		set := db.From(patch, "retired")
		if patch.Retired != nil {
			if *patch.Retired && current.Mounted {
				if err := takeOffTireSet(c, id, c.Today, nil); err != nil {
					return err
				}
			}
			set["retired_at"] = archivedAt(c, *patch.Retired, current.RetiredAt)
		}
		if _, err := db.Update[row.TireSet](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		out, err = getTireSet(c, id)
		return err
	})
	return out, err
}

// deleteTireSet deletes the set with its events, the readings they wrote and its attachments.
func deleteTireSet(c *app.Ctx, id string) error {
	err := c.Tx(func() error {
		if err := assertExists[row.TireSet](c, id, "Tire set"); err != nil {
			return err
		}
		events, err := db.Query[string](c.DB, "SELECT id FROM tire_set_events WHERE tire_set_id = ?", id)
		if err != nil {
			return err
		}
		for _, event := range events {
			if _, err := removeReadingsOfSource(c, contract.OdometerSourceTireChange, event); err != nil {
				return err
			}
		}
		return deleteByID[row.TireSet](c, id, "Tire set")
	})
	if err != nil {
		return err
	}
	return removeOwnedAttachments(c, "tire_set", id)
}

// mountTireSet mounts a set on its vehicle: the one that was mounted is taken off first (an event of the same day and
// odometer). All of it or nothing.
func mountTireSet(c *app.Ctx, assetID, setID string, in contract.MountTireSetRequest, userID *string) (out contract.TireSetDetail, err error) {
	err = c.Tx(func() error {
		if err := assertVehicleForWrite(c, assetID, "tire sets"); err != nil {
			return err
		}
		date := or(in.Date, c.Today)
		if err := assertNotFutureDate(c, date); err != nil {
			return err
		}
		set, err := tireSetRow(c, setID)
		switch {
		case err != nil:
			return err
		case set.AssetID != assetID:
			return app.NotFound("Tire set")
		case set.RetiredAt != nil:
			return app.Conflict("A retired tire set cannot be mounted")
		case set.Mounted:
			return app.Conflict("This tire set is already mounted")
		}
		before, err := db.QueryOne[string](c.DB, "SELECT id FROM tire_sets WHERE asset_id = ? AND mounted LIMIT 1", assetID)
		if err != nil {
			return err
		}
		if before != nil {
			since, err := db.Value[*string](c.DB, "SELECT max(date) FROM tire_set_events WHERE tire_set_id = ? AND kind = ?",
				*before, tireMounted)
			if err != nil {
				return err
			}
			if since != nil && date < *since {
				return app.InvalidField("date", "Must not be before the day the mounted set was mounted ("+*since+")")
			}
			if err := takeOffTireSet(c, *before, date, in.Odometer); err != nil {
				return err
			}
		}
		if _, err := db.Update[row.TireSet](c.DB, db.Set{"mounted": true}, "WHERE id = ?", setID); err != nil {
			return err
		}
		event, err := addTireEvent(c, setID, tireMounted, date, in.Odometer, nil)
		if err != nil {
			return err
		}
		if err := recordTireOdometer(c, assetID, date, in.Odometer, event.ID, userID); err != nil {
			return err
		}
		out, err = getTireSet(c, setID)
		return err
	})
	return out, err
}

// measureTread records a measurement: an event, and the set's current depth when it is the newest.
func measureTread(c *app.Ctx, setID string, in contract.MeasureTreadRequest, userID *string) (out contract.TireSetDetail, err error) {
	err = c.Tx(func() error {
		date := or(in.Date, c.Today)
		if err := assertNotFutureDate(c, date); err != nil {
			return err
		}
		set, err := tireSetRow(c, setID)
		if err != nil {
			return err
		}
		event, err := addTireEvent(c, setID, tireMeasured, date, in.Odometer, &in.TreadDepthMm)
		if err != nil {
			return err
		}
		if set.TreadMeasuredOn == nil || date >= *set.TreadMeasuredOn {
			if _, err := db.Update[row.TireSet](c.DB, db.Set{"tread_depth_mm": in.TreadDepthMm, "tread_measured_on": date},
				"WHERE id = ?", setID); err != nil {
				return err
			}
		}
		if err := recordTireOdometer(c, set.AssetID, date, in.Odometer, event.ID, userID); err != nil {
			return err
		}
		out, err = getTireSet(c, setID)
		return err
	})
	return out, err
}

func withTireSetHTML(d contract.TireSetDetail, err error) (contract.TireSetDetail, error) {
	if err == nil {
		d.NotesHTML = noteHTML(d.Notes)
	}
	return d, err
}

func ListTireSets(c *app.Ctx, assetID string, q contract.ListTireSetsQuery) (contract.Page[contract.TireSet], error) {
	page, err := listTireSets(c, assetID, q)
	for i := range page.Items {
		page.Items[i].NotesHTML = noteHTML(page.Items[i].Notes)
	}
	return page, err
}

func GetTireSet(c *app.Ctx, id string) (contract.TireSetDetail, error) {
	return withTireSetHTML(getTireSet(c, id))
}

func CreateTireSet(c *app.Ctx, assetID string, in contract.CreateTireSetRequest) (contract.TireSetDetail, error) {
	return withTireSetHTML(createTireSet(c, assetID, in))
}

func UpdateTireSet(c *app.Ctx, id string, patch contract.UpdateTireSetRequest) (contract.TireSetDetail, error) {
	return withTireSetHTML(updateTireSet(c, id, patch))
}

// DeleteTireSet also lets the tasks that count on the odometer know that the readings of the set's events are gone.
func DeleteTireSet(ctx context.Context, c *app.Ctx, id string) error {
	set, err := tireSetRow(c, id)
	if err != nil {
		return err
	}
	if err := deleteTireSet(c, id); err != nil {
		return err
	}
	return refreshOdometerReaders(ctx, c, set.AssetID)
}

func MountTireSet(ctx context.Context, c *app.Ctx, assetID, setID string, in contract.MountTireSetRequest) (contract.TireSetDetail, error) {
	set, err := mountTireSet(c, assetID, setID, in, c.UserID())
	if err == nil && in.Odometer != nil {
		err = refreshOdometerReaders(ctx, c, assetID)
	}
	return withTireSetHTML(set, err)
}

func MeasureTread(ctx context.Context, c *app.Ctx, setID string, in contract.MeasureTreadRequest) (contract.TireSetDetail, error) {
	set, err := measureTread(c, setID, in, c.UserID())
	if err == nil && in.Odometer != nil {
		err = refreshOdometerReaders(ctx, c, set.AssetID)
	}
	return withTireSetHTML(set, err)
}
