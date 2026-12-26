// Package homeassistant is the optional adapter of Home Assistant: the connection, the notification channel, the calendar
// provider and the polling. It registers itself with the seams of the core; the core does not know it.
package homeassistant

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/jobs"
)

const (
	// kind is the name of the connection, the calendar provider and the source of assets made from a device.
	kind = contract.IntegrationKindHomeassistant
	// signalSource is signals.source of the readings stored here.
	signalSource = "ha"

	calendarEveryMS = 6 * 60 * 60 * 1000
	// A change waits this long for a pass, so that a burst of edits causes one read.
	kick = 1500 * time.Millisecond
)

var job = &jobs.Job{Name: "homeassistant.scheduler", First: 20 * time.Second, Every: time.Minute, Run: Sweep}

// Jobs is what the adapter does on its own.
var Jobs = []*jobs.Job{job}

// Register wires the adapter into the seams of the core and returns what undoes it. Everything is inert until an
// administrator saves a connection.
func Register() (remove func()) {
	removals := []func(){
		core.Integrations.Register(kind, integration()),
		core.NotificationChannels.Register(contract.NotificationTargetChannelHANotify, channel{}),
		core.CalendarProviders.Register(kind, calendarProvider{}),
		// A task with something new to watch has its baseline within seconds.
		core.OnSignalNeedsChanged.On(func(*app.Ctx, struct{}) error {
			job.Soon(kick)
			return nil
		}),
		core.OnConnectionChanged.On(func(_ *app.Ctx, changed string) error {
			if changed == kind {
				clearEntityCache()
				connectionChanged.Store(true)
				job.Soon(kick)
			}
			return nil
		}),
	}
	return func() {
		for _, remove := range removals {
			remove()
		}
	}
}

var (
	// connectionChanged: the next pass reads at once, whatever the back-off and the calendars read before.
	connectionChanged atomic.Bool
	pass              sync.Mutex
	// lastSynced is when each watched calendar was read, by its key; only a pass touches it.
	lastSynced = map[string]int64{}
)

// Sweep keeps the readings current: the states of what is watched, and the calendars that were not read for six hours or
// have no dates yet.
func Sweep(ctx context.Context, c *app.Ctx) error {
	pass.Lock()
	defer pass.Unlock()
	force := connectionChanged.Swap(false)
	if force {
		clear(lastSynced)
	}
	if _, err := pollStates(ctx, c, force); err != nil {
		return err
	}
	_, err := syncCalendars(ctx, app.New(c.DB, clock.Now()), lastSynced, calendarEveryMS, force)
	return err
}
