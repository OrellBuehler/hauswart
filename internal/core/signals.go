package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// A numeric sample is written when the value changes and at least this often.
	sampleIntervalMS  = 6 * 60 * 60 * 1000
	sampleRetentionMS = 365 * 24 * 60 * 60 * 1000
	// A signal nobody has read for this long is forgotten.
	signalRetentionMS = 90 * 24 * 60 * 60 * 1000
)

// SignalReading is a value of an outside system: Numeric is nil when it is no number, Text the raw state (nil when the
// source has no value), ChangedAt when it last changed at the source.
type SignalReading struct {
	Key       string
	Numeric   *float64
	Text      *string
	Unit      *string
	ChangedAt int64
}

// SignalChange: Prev is nil the first time the signal is seen.
type SignalChange struct {
	Key  string
	Prev *SignalValue
	Next SignalValue
}

type SignalValue struct {
	Numeric   *float64
	Text      *string
	ChangedAt int64
}

// ExternalDateEntry is a date of an outside calendar in the household time zone.
type ExternalDateEntry struct {
	Date  string
	Title *string
}

func sameValue(a, b SignalValue) bool {
	if a.Numeric != nil && b.Numeric != nil {
		return *a.Numeric == *b.Numeric
	}
	return same(a.Numeric, b.Numeric) && same(a.Text, b.Text)
}

// upsertSignals stores the readings; skipped counts those without a value: the last known one stays, so a counter that was
// briefly unavailable can still be seen dropping, and the evaluator marks it stale once nothing valid arrives for a day.
func upsertSignals(c *app.Ctx, readings []SignalReading, source string) (changes []SignalChange, skipped int64, err error) {
	err = c.Tx(func() error {
		for _, r := range readings {
			if r.Numeric == nil && r.Text == nil {
				skipped++
				continue
			}
			stored, err := db.Find[row.Signal](c.DB, "WHERE key = ?", r.Key)
			if err != nil {
				return err
			}
			change := SignalChange{Key: r.Key, Next: SignalValue{r.Numeric, r.Text, r.ChangedAt}}
			unit := r.Unit
			if stored != nil {
				change.Prev = &SignalValue{stored.Numeric, stored.Text, int64(stored.ChangedAt)}
				if unit == nil {
					unit = stored.Unit
				}
			}
			changed := change.Prev == nil || !sameValue(*change.Prev, change.Next)
			if _, err := db.InsertOr[row.Signal](c.DB, db.Set{
				"key": r.Key, "numeric": r.Numeric, "text": r.Text, "unit": unit, "changed_at": r.ChangedAt, "seen_at": c.Now,
				"source": source,
			}, "ON CONFLICT(key) DO UPDATE SET numeric = excluded.numeric, text = excluded.text, unit = excluded.unit,"+
				" changed_at = excluded.changed_at, seen_at = excluded.seen_at, source = excluded.source"); err != nil {
				return err
			}
			if changed {
				changes = append(changes, change)
			}
			if r.Numeric == nil {
				continue
			}
			last, err := db.Value[*int64](c.DB, "SELECT max(at) FROM signal_samples WHERE key = ?", r.Key)
			if err != nil {
				return err
			}
			if changed || last == nil || c.Now-*last >= sampleIntervalMS {
				if _, err := db.InsertOr[row.SignalSample](c.DB, db.Set{"key": r.Key, "at": c.Now, "value": *r.Numeric},
					"ON CONFLICT DO NOTHING"); err != nil {
					return err
				}
			}
		}
		return nil
	})
	return changes, skipped, err
}

// ReplaceExternalDates replaces all dates of one subscription key and says whether anything changed.
func ReplaceExternalDates(c *app.Ctx, key string, entries []ExternalDateEntry) (changed bool, err error) {
	type day struct{ date, title string }
	var wanted []day
	for _, e := range entries {
		if d := (day{e.Date, js.Cut(or(e.Title, ""), 200)}); !slices.Contains(wanted, d) {
			wanted = append(wanted, d)
		}
	}
	err = c.Tx(func() error {
		current, err := db.List[row.ExternalDate](c.DB, "WHERE key = ?", key)
		if err != nil {
			return err
		}
		if len(current) == len(wanted) && !slices.ContainsFunc(current, func(r row.ExternalDate) bool {
			return !slices.Contains(wanted, day{r.Date, r.Title})
		}) {
			return nil
		}
		changed = true
		if _, err := db.Delete[row.ExternalDate](c.DB, "WHERE key = ?", key); err != nil {
			return err
		}
		for _, d := range wanted {
			if _, err := db.Insert[row.ExternalDate](c.DB, db.Set{"key": key, "date": d.date, "title": d.title}); err != nil {
				return err
			}
		}
		return nil
	})
	return changed, err
}

// HasExternalDates: an adapter syncs calendars that have none.
func HasExternalDates(c *app.Ctx, key string) (bool, error) {
	n, err := db.Count[row.ExternalDate](c.DB, "WHERE key = ?", key)
	return n > 0, err
}

// pruneSignals forgets samples older than a year, signals nobody has read for 90 days and calendar dates no task uses.
// Readings a person typed in are sparse and the only record of their history: they and their samples stay.
func pruneSignals(c *app.Ctx, watchedCalendarKeys []string) (samples, signals, days int64, err error) {
	if samples, err = db.Delete[row.SignalSample](c.DB, "WHERE at < ? AND key NOT IN (SELECT key FROM signals WHERE source = ?)",
		c.Now-sampleRetentionMS, engine.ManualSource); err != nil {
		return
	}
	if signals, err = db.Delete[row.Signal](c.DB, "WHERE seen_at < ? AND source <> ?",
		c.Now-signalRetentionMS, engine.ManualSource); err != nil {
		return
	}
	days, err = db.Delete[row.ExternalDate](c.DB, "WHERE key NOT IN (?)", db.In(watchedCalendarKeys))
	return
}
