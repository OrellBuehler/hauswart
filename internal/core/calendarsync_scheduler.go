package core

import (
	"context"
	"slices"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// Every target is synced at least this often, to notice events somebody deleted in the calendar.
	syncIntervalMS = 15 * 60 * 1000
	// A change waits this long for a pass, so that a burst of edits causes one.
	syncKick = 2 * time.Second
)

// OnCalendarSyncWanted: something happened that calls for a pass of SweepCalendarSync after this pause. The one who
// runs that job listens.
var OnCalendarSyncWanted Event[time.Duration]

// forcedTargets are synced at the next pass, whatever their back-off says.
var forcedTargets = struct {
	sync.Mutex
	ids map[string]bool
}{ids: map[string]bool{}}

func forceTarget(id string) {
	forcedTargets.Lock()
	defer forcedTargets.Unlock()
	forcedTargets.ids[id] = true
}

func takeForced(id string) bool {
	forcedTargets.Lock()
	defer forcedTargets.Unlock()
	forced := forcedTargets.ids[id]
	delete(forcedTargets.ids, id)
	return forced
}

func init() {
	// A target that was saved, and one whose connection changed, is synced after a short pause.
	OnCalendarTargetChanged.On(func(c *app.Ctx, id string) error {
		forceTarget(id)
		return OnCalendarSyncWanted.Emit(c, syncKick)
	})
	OnConnectionChanged.On(func(c *app.Ctx, kind string) error {
		if !slices.Contains(contract.CalendarProviders, kind) {
			return nil
		}
		targets, err := runnableCalendarTargets(c)
		if err != nil {
			return err
		}
		for _, t := range targets {
			if t.Provider == kind {
				forceTarget(t.ID)
			}
		}
		return OnCalendarSyncWanted.Emit(c, syncKick)
	})
	// A completion moves the next due date.
	OnCompletionRecorded.On(func(c *app.Ctx, _ CompletionFacts) error { return OnCalendarSyncWanted.Emit(c, syncKick) })
	OnCompletionRevoked.On(func(c *app.Ctx, _ CompletionRevoked) error { return OnCalendarSyncWanted.Emit(c, syncKick) })
}

// calendarDue says, without calling any calendar, whether a target is to be synced now.
func calendarDue(c *app.Ctx, t row.CalendarTarget) (bool, error) {
	if takeForced(t.ID) {
		return true, nil
	}
	since := int64(0)
	if t.LastCheckedAt != nil {
		since = c.Now - int64(*t.LastCheckedAt)
	}
	// A failed run is tried again as soon as its back-off is over, whatever else is pending.
	if t.ConsecutiveFailures > 0 {
		return t.LastCheckedAt == nil || since >= BackoffMS(t.ConsecutiveFailures, 0), nil
	}
	if t.LastCheckedAt == nil || since >= syncIntervalMS {
		return true, nil
	}
	settings, err := itemSettingsOf(c, t)
	if err != nil {
		// The run records it and the back-off; looking at it here would only log every time.
		return true, nil
	}
	desired, err := buildDesiredItems(c, settings)
	if err != nil {
		return false, err
	}
	links, err := calendarLinks(c, t.ID)
	if err != nil {
		return false, err
	}
	return hasPendingChanges(desired, links), nil
}

// SweepCalendarSync keeps every calendar target current: it syncs those with something the app knows to have changed
// since their last run (a new appointment, a completed task, a moved deadline), and every one at least every 15 minutes,
// which is how events somebody deleted in the calendar are noticed. A target that failed waits out its back-off.
func SweepCalendarSync(ctx context.Context, c *app.Ctx) error {
	targets, err := runnableCalendarTargets(c)
	if err != nil {
		return err
	}
	for _, listed := range targets {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := sweepTarget(ctx, app.New(c.DB, clock.Now()), listed.ID); err != nil && !app.HasCode(err, contract.ErrorCodeNotFound) {
			// A target that was deleted while its run went on has nothing left to sync.
			logs.Error("calendar_sync.target_failed", err)
		}
	}
	return nil
}

func sweepTarget(ctx context.Context, c *app.Ctx, id string) error {
	// Read again: an earlier target of this pass may have taken a while.
	t, err := db.Get[row.CalendarTarget](c.DB, id)
	if err != nil || t == nil || !t.Enabled {
		return err
	}
	if due, err := calendarDue(c, *t); err != nil || !due {
		return err
	}
	result, err := syncCalendarTarget(ctx, c, id)
	switch {
	case err != nil:
		return err
	case result.Error != nil && result.Error.Code == "busy":
		// Somebody else's run for this target is going on: the request is not lost, it comes round again.
		forceTarget(id)
		return OnCalendarSyncWanted.Emit(c, syncKick)
	case result.OK && result.Counts.Remaining > 0:
		// Only after a good run: a failed one has to wait out its back-off.
		forceTarget(id)
		return OnCalendarSyncWanted.Emit(c, 0)
	}
	return nil
}
