package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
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

type IngestSummary struct {
	Changed, Skipped, AutoCompleted, ReactionsScheduled, ReactionsFired, Evaluated int64
}

// ExternalDateEntry is a date of an outside calendar in the household time zone.
type ExternalDateEntry struct {
	Date  string
	Title *string
}

// SignalNeeds is what tasks and hints look at in outside systems.
type SignalNeeds struct {
	EntityIDs []string
	// Calendars: Key is what the external dates are keyed by.
	Calendars []CalendarNeed
}

type CalendarNeed struct {
	Key, EntityID string
	SummaryMatch  *string
}

// upsertSignals stores the readings; skipped counts those without a value (the last known one stays).
func upsertSignals(c *app.Ctx, readings []SignalReading, source string) (changes []SignalChange, skipped int64, err error) {
	panic("not ported: signals/service.ts")
}
func HasExternalDates(c *app.Ctx, key string) (bool, error) { panic("not ported: signals/service.ts") }

// ReplaceExternalDates says whether anything changed.
func ReplaceExternalDates(c *app.Ctx, key string, entries []ExternalDateEntry) (bool, error) {
	panic("not ported: signals/service.ts")
}

// settleSignalChanges lets tasks and hints react to changes that are committed; never call it inside a transaction.
func settleSignalChanges(ctx context.Context, c *app.Ctx, changes []SignalChange) (IngestSummary, error) {
	panic("not ported: signals/ingest.ts")
}
func IngestSignals(ctx context.Context, c *app.Ctx, readings []SignalReading, source string) (IngestSummary, error) {
	panic("not ported: signals/ingest.ts")
}

// AfterCalendarSync evaluates the tasks that read these calendars and answers how many.
func AfterCalendarSync(ctx context.Context, c *app.Ctx, keys []string) (int64, error) {
	panic("not ported: signals/ingest.ts")
}

// tasksReading are the ids of the tasks that look at one of these.
func tasksReading(c *app.Ctx, entityIDs, calendarKeys []string) ([]string, error) {
	panic("not ported: signals/watch.ts")
}

// WatchedEntities is what an adapter has to follow.
func WatchedEntities(c *app.Ctx) (SignalNeeds, error) { panic("not ported: signals/watch.ts") }

// signalNeedsChanged tells the adapters once the transaction is committed.
func signalNeedsChanged(c *app.Ctx) error { panic("not ported: signals/watch.ts") }
