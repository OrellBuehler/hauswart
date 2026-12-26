package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// The recorded arguments are spelled as in TypeScript.
type recordedReading struct {
	Key       string   `json:"key"`
	Numeric   *float64 `json:"numeric"`
	Text      *string  `json:"text"`
	Unit      *string  `json:"unit"`
	ChangedAt int64    `json:"changedAt"`
}

type recordedValue struct {
	Numeric   *float64 `json:"numeric"`
	Text      *string  `json:"text"`
	ChangedAt int64    `json:"changedAt"`
}

type recordedChange struct {
	Key  string         `json:"key"`
	Prev *recordedValue `json:"prev"`
	Next recordedValue  `json:"next"`
}

func readings(in []recordedReading) []SignalReading {
	return mapSlice(in, func(r recordedReading) SignalReading { return SignalReading(r) })
}

func signalChanges(in []recordedChange) []SignalChange {
	return mapSlice(in, func(r recordedChange) SignalChange {
		return SignalChange{Key: r.Key, Prev: (*SignalValue)(r.Prev), Next: SignalValue(r.Next)}
	})
}

func TestSignalsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/signals.json.gz", map[string]any{
		"upsertSignals": func(c *app.Ctx, in []recordedReading, source string) (any, error) {
			changed, skipped, err := upsertSignals(c, readings(in), source)
			return struct {
				Changes []SignalChange
				Skipped int64
			}{changed, skipped}, err
		},
		"replaceExternalDates": func(c *app.Ctx, key string, in []struct {
			Date  string  `json:"date"`
			Title *string `json:"title"`
		}) (bool, error) {
			entries := make([]ExternalDateEntry, len(in))
			for i, e := range in {
				entries[i] = ExternalDateEntry{Date: e.Date, Title: e.Title}
			}
			return ReplaceExternalDates(c, key, entries)
		},
		"hasExternalDates": HasExternalDates,
		"pruneSignals": func(c *app.Ctx, keys []string) (any, error) {
			samples, signals, days, err := pruneSignals(c, keys)
			return struct{ Samples, Signals, Dates int64 }{samples, signals, days}, err
		},
		"ingestSignals": func(c *app.Ctx, in []recordedReading, source string) (IngestSummary, error) {
			return IngestSignals(t.Context(), c, readings(in), source)
		},
		"afterCalendarSync": func(c *app.Ctx, keys []string) (int64, error) { return AfterCalendarSync(t.Context(), c, keys) },
		"applyAutoComplete": func(c *app.Ctx, in []recordedChange) ([]string, error) {
			return applyAutoComplete(c, signalChanges(in))
		},
		"scheduleReactions": func(c *app.Ctx, in []recordedChange) (int64, error) { return scheduleReactions(c, signalChanges(in)) },
		"processDueReactions": func(c *app.Ctx) (any, error) {
			sent, cancelled, err := processDueReactions(t.Context(), c)
			return struct{ Sent, Cancelled int64 }{sent, cancelled}, err
		},
		"runSignalWorker": func(c *app.Ctx) (any, error) {
			reactions, delivered, err := runSignalWorker(t.Context(), c)
			return struct{ Reactions, Delivered int64 }{reactions, delivered}, err
		},
		"activeTriggers": func(c *app.Ctx) (any, error) {
			active, err := activeTriggers(c)
			type trigger struct {
				TaskID  string
				Trigger contract.Trigger
			}
			return mapSlice(active, func(a activeTrigger) trigger { return trigger{a.taskID, a.trigger} }), err
		},
		"watchedEntities":    WatchedEntities,
		"tasksReading":       tasksReading,
		"signalNeedsChanged": func(c *app.Ctx) error { return signalNeedsChanged(c) },
	}, "autoCompleteRulesOf", // takes no database; watchedEntities covers it
		"getSignal", "listSamples") // helpers of the TypeScript tests
}
