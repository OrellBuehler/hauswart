package main

import (
	"context"
	"time"

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/homeassistant"
	"github.com/orellbuehler/hauswart/internal/jobs"
	"github.com/orellbuehler/hauswart/internal/kept"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/paperless"
	"github.com/orellbuehler/hauswart/internal/push"
)

// background makes the adapters available and lists everything the server does on its own.
func background() ([]*jobs.Job, error) {
	calendars := &jobs.Job{Name: "calendar_sync.scheduler", First: 30 * time.Second, Every: time.Minute, Run: core.SweepCalendarSync}
	core.OnCalendarSyncWanted.On(func(_ *app.Ctx, pause time.Duration) error {
		calendars.Soon(pause)
		return nil
	})
	all := []*jobs.Job{
		{Name: "tasks.evaluator", First: 10 * time.Second, Every: 5 * time.Minute, Run: whole(core.SweepTasks)},
		{Name: "signals.worker", First: 15 * time.Second, Every: 30 * time.Second, Run: whole(core.SweepSignals)},
		{Name: "signals.purge", First: 20 * time.Second, Every: 6 * time.Hour, Run: whole(core.SweepSignalData)},
		{Name: "costs.recurrences", First: 20 * time.Second, Every: 5 * time.Minute, Run: whole(core.BookDueCostRecurrences)},
		{Name: "auth.purge", First: time.Minute, Every: 6 * time.Hour, Run: whole(purge)},
		{Name: "attachments.sweep", First: 5 * time.Minute, Every: 24 * time.Hour, Run: whole(core.SweepAttachments)},
		calendars,
	}
	settings, err := core.ReadBackupSettings()
	if err != nil {
		return nil, err
	}
	if settings != nil {
		all = append(all, &jobs.Job{Name: "backup", First: time.Minute, Every: time.Hour, Run: whole(core.RunBackup)})
	}
	// Channels are served in the order they were registered in: web push first.
	push.Register()
	homeassistant.Register()
	kept.Register()
	paperless.Register()
	all = append(all, homeassistant.Jobs...)
	all = append(all, kept.Jobs...)
	all = append(all, paperless.Jobs...)
	return all, core.ResumeUploads(app.Background())
}

// alone is a job that nothing outside of the server can hold up.
func whole(run func(c *app.Ctx) error) func(context.Context, *app.Ctx) error {
	return func(_ context.Context, c *app.Ctx) error { return run(c) }
}

func purge(c *app.Ctx) error {
	sessions, tokens, err := auth.PurgeCredentials(c.DB, c.Now)
	if err != nil {
		return err
	}
	logs.Info("auth.purge", "sessions", sessions, "tokens", tokens)
	if links, feeds, err := core.PurgeDeadShareLinks(c); err != nil {
		return err
	} else if links > 0 || feeds > 0 {
		logs.Info("share.purge", "guestLinks", links, "feeds", feeds)
	}
	if keys, err := api.PruneKeys(c.DB, c.Now); err != nil {
		return err
	} else if keys > 0 {
		logs.Info("idempotency.purge", "keys", keys)
	}
	return nil
}
