package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
)

// runSignalWorker is one pass over the time-driven parts of signals: due hint reactions, held-back and failed deliveries.
func runSignalWorker(ctx context.Context, c *app.Ctx) (reactions, delivered int64, err error) {
	if reactions, _, err = processDueReactions(ctx, c); err != nil {
		return reactions, 0, err
	}
	sent, _, retried, err := retryDeliveries(ctx, c)
	return reactions, sent + retried, err
}

// SweepSignals keeps hint reactions and deliveries going without any adapter.
func SweepSignals(c *app.Ctx) error {
	_, _, err := runSignalWorker(context.Background(), c)
	return err
}

// SweepSignalData is the housekeeping of old samples, forgotten signals and delivery records.
func SweepSignalData(c *app.Ctx) error {
	needs, err := WatchedEntities(c)
	if err != nil {
		return err
	}
	if _, _, _, err := pruneSignals(c, mapSlice(needs.Calendars, func(n CalendarNeed) string { return n.Key })); err != nil {
		return err
	}
	_, err = pruneDeliveries(c)
	return err
}
