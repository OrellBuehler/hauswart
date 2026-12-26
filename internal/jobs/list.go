package jobs

import (
	"context"
	"time"

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// All is everything the server does on its own.
var All = []*Job{
	{Name: "auth.purge", First: time.Minute, Every: 6 * time.Hour, Run: purge},
}

func purge(_ context.Context, c *app.Ctx) error {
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
