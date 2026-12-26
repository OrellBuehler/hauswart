package core

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
	"github.com/orellbuehler/hauswart/internal/vehicles"
)

// OdometerInput is a reading to store.
type OdometerInput struct {
	AssetID string
	// Date is not in the future.
	Date   string
	Value  float64
	Source string
	// SourceID is the record the reading comes from; saving the same source and record again changes that reading.
	SourceID *string
	// Note that is not given stays as it is.
	Note      schema.Opt[string]
	CreatedBy *string
	// Force accepts a value lower than the reading before (a replaced instrument cluster).
	Force bool
	// DateField, ValueField and AssetField are blamed in a 400; "" is date, value and the request as a whole.
	DateField, ValueField, AssetField string
}

// outOfOrder is the usual field error plus the neighbouring reading in the way, so a client never has to read the message.
func outOfOrder(field, code, what string, neighbour *row.OdometerReading) error {
	message := fmt.Sprintf("%s of %s on %s; send force to take it anyway", what, js.String(neighbour.Value), neighbour.Date)
	return app.InvalidFieldWith(field, message, map[string]any{
		"code": code, "field": field,
		"reading": contract.OdometerRefusalDetailsReading{Value: neighbour.Value, Date: neighbour.Date},
	})
}

// assertReadingInOrder: a value lower than the reading before (the latest one on or before the date) or higher than the
// reading after (the first one on a later date) is a 400 on the field. exclude leaves out the reading being changed.
func assertReadingInOrder(c *app.Ctx, assetID, date string, value float64, field string, exclude *string) error {
	neighbour := func(rest string) (*row.OdometerReading, error) {
		return db.Find[row.OdometerReading](c.DB, "WHERE asset_id = ? AND id <> ? AND "+rest, assetID, or(exclude, ""), date)
	}
	before, err := neighbour("date <= ?" + newestReading)
	if err != nil {
		return err
	}
	if before != nil && value < before.Value {
		return outOfOrder(field, contract.OdometerRefusalCodeLowerThanPrevious, "Lower than the reading", before)
	}
	after, err := neighbour("date > ?" + oldestReading)
	if err != nil {
		return err
	}
	if after != nil && value > after.Value {
		return outOfOrder(field, contract.OdometerRefusalCodeHigherThanNext, "Higher than the later reading", after)
	}
	return nil
}

// writeOdometer stores a reading and brings the signal the tasks read up to date, in one transaction. It answers what
// changed in the signal; the follow-up (settleOdometer) is the caller's, after the transaction.
func writeOdometer(c *app.Ctx, in OdometerInput) (reading row.OdometerReading, changes []SignalChange, err error) {
	dateField, valueField := cmp.Or(in.DateField, "date"), cmp.Or(in.ValueField, "value")
	err = c.Tx(func() error {
		kind, err := vehicleKindOf(c, in.AssetID)
		if err != nil {
			return err
		}
		const notAVehicle = "Only vehicles have an odometer"
		switch {
		case kind != kindVehicle && in.AssetField != "":
			return app.InvalidField(in.AssetField, notAVehicle)
		case kind != kindVehicle:
			return app.Invalid(notAVehicle)
		case !dates.IsValid(in.Date):
			return app.InvalidField(dateField, "Expected a valid YYYY-MM-DD date")
		case in.Date > c.Today:
			return app.InvalidField(dateField, "Must not be in the future")
		case math.IsNaN(in.Value) || in.Value < 0 || in.Value > contract.MaxOdometerValue:
			return app.InvalidField(valueField, fmt.Sprintf("Must be a number from 0 to %d", contract.MaxOdometerValue))
		}

		var existing *row.OdometerReading
		if filled(in.SourceID) != nil {
			if existing, err = db.Find[row.OdometerReading](c.DB, "WHERE source = ? AND source_id = ?", in.Source, in.SourceID); err != nil {
				return err
			}
		}
		if !in.Force {
			var exclude *string
			if existing != nil {
				exclude = &existing.ID
			}
			if err := assertReadingInOrder(c, in.AssetID, in.Date, in.Value, valueField, exclude); err != nil {
				return err
			}
		}

		set := db.Set{"asset_id": in.AssetID, "date": in.Date, "value": in.Value}.Patch("note", in.Note)
		touched := []string{in.AssetID}
		if existing != nil {
			rows, err := db.Update[row.OdometerReading](c.DB, set, "WHERE id = ?", existing.ID)
			if err != nil {
				return err
			}
			reading = rows[0]
			// A reading that moved to another vehicle leaves the signal of the first one behind.
			touched = append(touched, existing.AssetID)
		} else {
			set["source"], set["source_id"], set["created_by"], set["created_at"] = in.Source, in.SourceID, in.CreatedBy, c.Instant()
			if reading, err = db.Insert[row.OdometerReading](c.DB, set); err != nil {
				return err
			}
		}
		changes, err = syncOdometerSignals(c, touched)
		return err
	})
	return reading, changes, err
}

func syncOdometerSignals(c *app.Ctx, assetIDs []string) (changes []SignalChange, err error) {
	for _, id := range distinct(assetIDs) {
		more, err := syncOdometerSignal(c, id)
		if err != nil {
			return nil, err
		}
		changes = append(changes, more...)
	}
	return changes, nil
}

// readingInstant is when a reading counts as having been taken: noon of its date in the household zone, or the moment it
// was entered when that was earlier. It follows from the row alone, so the history can be rebuilt at any time.
func readingInstant(r row.OdometerReading) int64 {
	return min(dates.ZonedInstant(r.Date, "12:00", config.TimeZone()), int64(r.CreatedAt))
}

// forgetOdometerSignal forgets the signal of a vehicle's odometer with its history; its readings are not touched.
func forgetOdometerSignal(c *app.Ctx, assetID string) error {
	key := vehicles.OdometerKey(assetID)
	if _, err := c.DB.Exec("DELETE FROM signal_samples WHERE key = ?", key); err != nil {
		return err
	}
	_, err := c.DB.Exec("DELETE FROM signals WHERE key = ?", key)
	return err
}

// A counter task remembers the first value it saw until a completion snapshots one. When the reading it came from is
// deleted or corrected, the value would stay and count from a number the vehicle never showed (a typo of 960000 against a
// real 96000 makes the task due at once), so a starting value no reading has any more is forgotten.
func forgetStaleBaselines(c *app.Ctx, assetID string) error {
	ids, err := tasksReading(c, []string{vehicles.OdometerKey(assetID)}, nil)
	if err != nil || len(ids) == 0 {
		return err
	}
	_, err = c.DB.Exec(`UPDATE task_state SET counter_baseline = NULL, updated_at = ?
		WHERE task_id IN (?) AND counter_baseline IS NOT NULL AND NOT EXISTS
			(SELECT 1 FROM odometer_readings r WHERE r.asset_id = ? AND r.value = task_state.counter_baseline)`,
		c.Instant(), db.In(ids), assetID)
	return err
}

const odometerSampleBatch = 500

// syncOdometerSignal makes the engine's view of a vehicle's odometer match its readings: the newest one becomes the
// signal `odometer:<asset id>` (source manual, so it never goes stale) and every reading is a sample, which is what
// estimates are drawn from. A vehicle without readings has no signal. Run it in the transaction of the change.
func syncOdometerSignal(c *app.Ctx, assetID string) ([]SignalChange, error) {
	readings, err := db.List[row.OdometerReading](c.DB, "WHERE asset_id = ?"+oldestReading, assetID)
	if err != nil {
		return nil, err
	}
	if err := forgetStaleBaselines(c, assetID); err != nil {
		return nil, err
	}
	if len(readings) == 0 {
		return nil, forgetOdometerSignal(c, assetID)
	}
	key := vehicles.OdometerKey(assetID)
	unit, err := odometerUnitOf(c, assetID)
	if err != nil {
		return nil, err
	}
	latest := readings[len(readings)-1]
	text := js.String(latest.Value)
	changes, _, err := upsertSignals(c, []SignalReading{{
		Key: key, Numeric: &latest.Value, Text: &text, Unit: &unit, ChangedAt: readingInstant(latest),
	}}, contract.ManualSignalSource)
	if err != nil {
		return nil, err
	}

	// One sample per moment; of two readings taken at the same moment the one entered last stays.
	var moments []int64
	values := map[int64]float64{}
	for _, r := range readings {
		at := readingInstant(r)
		if _, seen := values[at]; !seen {
			moments = append(moments, at)
		}
		values[at] = r.Value
	}
	if _, err := c.DB.Exec("DELETE FROM signal_samples WHERE key = ?", key); err != nil {
		return nil, err
	}
	for len(moments) > 0 {
		batch := moments[:min(len(moments), odometerSampleBatch)]
		moments = moments[len(batch):]
		var args []any
		for _, at := range batch {
			args = append(args, key, dates.Instant(at), values[at])
		}
		if _, err := c.DB.Exec("INSERT INTO signal_samples (key, at, value) VALUES "+
			strings.TrimSuffix(strings.Repeat("(?, ?, ?), ", len(batch)), ", "), args...); err != nil {
			return nil, err
		}
	}
	return changes, nil
}

// settleOdometer is what follows a change of readings: the tasks that count on the odometer are evaluated again, so due
// dates move at once, and what became due is announced. With changes in the signal the whole follow-up runs.
func settleOdometer(ctx context.Context, c *app.Ctx, assetID string, changes []SignalChange) error {
	if len(changes) > 0 {
		_, err := settleSignalChanges(ctx, c, changes)
		return err
	}
	return refreshOdometerReaders(ctx, c, assetID)
}

// refreshOdometerReaders evaluates the tasks whose trigger reads this vehicle's odometer and announces what became due.
func refreshOdometerReaders(ctx context.Context, c *app.Ctx, assetID string) error {
	ids, err := tasksReading(c, []string{vehicles.OdometerKey(assetID)}, nil)
	if err != nil || len(ids) == 0 {
		return err
	}
	if _, _, err := EvaluateTasks(c, ids); err != nil {
		return err
	}
	_, err = generateNotifications(ctx, c)
	return err
}

// recordOdometer stores a reading and lets the tasks that count on it know.
func recordOdometer(ctx context.Context, c *app.Ctx, in OdometerInput) (contract.OdometerReading, error) {
	reading, changes, err := writeOdometer(c, in)
	if err != nil {
		return contract.OdometerReading{}, err
	}
	return wire[contract.OdometerReading](reading), settleOdometer(ctx, c, reading.AssetID, changes)
}

// RecordOdometer is a reading a person typed in.
func RecordOdometer(ctx context.Context, c *app.Ctx, assetID string, in contract.RecordOdometerRequest) (contract.OdometerReading, error) {
	return recordOdometer(ctx, c, OdometerInput{
		AssetID: assetID, Date: or(in.Date, c.Today), Value: in.Value, Source: contract.OdometerSourceManual,
		Note: in.Note, CreatedBy: c.UserID(), Force: in.Force != nil && *in.Force,
	})
}

// odometerAssetOfCompletion is the vehicle a completion recorded a reading for, nil if it did not.
func odometerAssetOfCompletion(c *app.Ctx, completionID string) (*string, error) {
	return db.QueryOne[string](c.DB, "SELECT asset_id FROM odometer_readings WHERE source = ? AND source_id = ?",
		contract.OdometerSourceCompletion, completionID)
}

// removeReadingsOfSource deletes the readings a record wrote (its completion was undone, its service log entry deleted
// or cleared).
func removeReadingsOfSource(c *app.Ctx, source, sourceID string) (changes []SignalChange, err error) {
	err = c.Tx(func() error {
		assets, err := db.Query[string](c.DB,
			"DELETE FROM odometer_readings WHERE source = ? AND source_id = ? RETURNING asset_id", source, sourceID)
		if err != nil {
			return err
		}
		changes, err = syncOdometerSignals(c, assets)
		return err
	})
	return changes, err
}

// The records readings are written for: what a message calls one, and where it has to exist still.
var odometerOwners = map[string]struct{ words, table string }{
	contract.OdometerSourceCompletion: {"a task completion", "task_completions WHERE revoked_at IS NULL AND"},
	contract.OdometerSourceServiceLog: {"a service log entry", "service_log WHERE"},
	contract.OdometerSourceFuelLog:    {"a fuel log entry", "fuel_logs WHERE"},
	contract.OdometerSourceTireChange: {"a tire change", "tire_set_events WHERE"},
}

// DeleteOdometerReading deletes a reading a person typed in. One written for another record belongs to it and follows
// it (409); one whose record is gone belongs to nobody and may go.
func DeleteOdometerReading(ctx context.Context, c *app.Ctx, id string) error {
	reading, err := db.Get[row.OdometerReading](c.DB, id)
	if err != nil || reading == nil {
		return orNotFound(err, "Odometer reading")
	}
	if owner, owned := odometerOwners[reading.Source]; owned && reading.SourceID != nil {
		exists, err := db.Value[bool](c.DB, "SELECT EXISTS (SELECT 1 FROM "+owner.table+" id = ?)", *reading.SourceID)
		if err != nil {
			return err
		}
		if exists {
			return app.Conflict("This reading belongs to " + owner.words + "; change or delete that record instead").
				With(map[string]any{"source": reading.Source, "sourceId": reading.SourceID})
		}
	}
	var changes []SignalChange
	if err := c.Tx(func() error {
		if _, err := c.DB.Exec("DELETE FROM odometer_readings WHERE id = ?", id); err != nil {
			return err
		}
		changes, err = syncOdometerSignal(c, reading.AssetID)
		return err
	}); err != nil {
		return err
	}
	return settleOdometer(ctx, c, reading.AssetID, changes)
}

type readingCursor struct {
	D string `json:"d"`
	T int64  `json:"t"`
	R int64  `json:"r"`
}

// ListReadings is newest first by date, then by when entered; keyset pages on (date, created_at, rowid).
func ListReadings(c *app.Ctx, assetID string, q contract.PaginationQuery) (out contract.Page[contract.OdometerReading], err error) {
	if err := assertVehicleForRead(c, assetID); err != nil {
		return out, err
	}
	var f db.Filter
	f.Add("asset_id = ?", assetID)
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[readingCursor](*q.Cursor)
		if err != nil {
			return out, err
		}
		f.Add("(date, created_at, rowid) < (?, ?, ?)", at.D, at.T, at.R)
	}
	type numbered struct {
		row.OdometerReading
		Rowid int64
	}
	rows, err := db.Query[numbered](c.DB, "SELECT "+row.OdometerReadingTable.Cols("")+", rowid FROM odometer_readings "+
		f.Where()+newestReading+" LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	rows, out.NextCursor = app.PageOf(rows, q.Limit, func(r numbered) any {
		return readingCursor{r.Date, int64(r.CreatedAt), r.Rowid}
	})
	out.Items = mapSlice(rows, func(r numbered) contract.OdometerReading { return wire[contract.OdometerReading](r.OdometerReading) })
	return out, nil
}

// odometerVehicleOf is the vehicle a task counts the odometer of, "" if none or if there is no such vehicle.
func odometerVehicleOf(c *app.Ctx, taskID string) (string, error) {
	stored, err := db.QueryOne[string](c.DB, "SELECT trigger FROM tasks WHERE id = ?", taskID)
	if err != nil || stored == nil {
		return "", err
	}
	trigger, err := schema.Stored[contract.Trigger](contract.TriggerSchema, []byte(*stored), "tasks.trigger")
	if err != nil || trigger.Type != "counter_delta" || trigger.EntityID == nil {
		return "", nil
	}
	assetID, ok := vehicles.AssetIDOfOdometerKey(*trigger.EntityID)
	if !ok {
		return "", nil
	}
	kind, err := db.Value[string](c.DB, "SELECT kind FROM assets WHERE id = ?", assetID)
	if err != nil || kind != kindVehicle {
		return "", err
	}
	return assetID, nil
}

// recordCompletionReading: completing a task that counts a vehicle's odometer with a reading (the service done at 84,200
// km) records that reading, dated the day of the completion (today at the latest). One that repeats what the odometer
// showed then adds nothing; a lower one than before is refused, which stops the completion too.
func recordCompletionReading(c *app.Ctx, done CompletionFacts) error {
	if done.CounterValue == nil {
		return nil
	}
	assetID, err := odometerVehicleOf(c, done.TaskID)
	if err != nil || assetID == "" {
		return err
	}
	// A completion may be a few minutes ahead of the clock, which at midnight is already tomorrow.
	date := min(done.CompletedDate, c.Today)
	before, err := readingOnOrBefore(c, assetID, date)
	if err != nil || before != nil && before.Value == *done.CounterValue {
		return err
	}
	_, _, err = writeOdometer(c, OdometerInput{
		AssetID: assetID, Date: date, Value: *done.CounterValue, Source: contract.OdometerSourceCompletion,
		SourceID: &done.ID, CreatedBy: done.UserID,
		DateField: "completedAt", ValueField: "counterValue", AssetField: "counterValue",
	})
	return err
}

func init() {
	OnCompletionRecorded.On(recordCompletionReading)
	OnCompletionRevoked.On(func(c *app.Ctx, revoked CompletionRevoked) error {
		_, err := removeReadingsOfSource(c, contract.OdometerSourceCompletion, revoked.Completion.ID)
		return err
	})
}
