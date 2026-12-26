// Package paperless connects Paperless-ngx, which holds the household's documents: the connection settings with their
// pickers, the document provider and the sync of each person's view into the cache. Every call uses one person's own
// connection, so Paperless itself says what they see. Register makes it available; the core never names it.
package paperless

import (
	"context"
	"sync/atomic"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/jobs"
)

// Kind is the name under which connections and document references of this adapter are stored.
const Kind = "paperless"

// Wait this long after a change before reading, so that a burst of edits causes one read.
const settle = 1500 * time.Millisecond

var job = &jobs.Job{Name: "paperless.scheduler", First: 30 * time.Second, Every: 30 * time.Minute, Run: Sweep}

// Jobs is what the adapter does on its own.
var Jobs = []*jobs.Job{job}

// forced is set when a saved connection asks the next sweep to try even what is backing off.
var forced atomic.Bool

// Register makes the connection kind and the document provider available and returns the function that withdraws them. A
// Sweep follows when a connection was saved (the backoff is then ignored) and when something was linked, so that other
// people's caches catch up with a document they may see too.
func Register() (remove func()) {
	removals := []func(){
		core.Integrations.Register(Kind, integration),
		core.DocumentProviders.Register(Kind, provider{}),
		core.OnConnectionChanged.On(func(_ *app.Ctx, kind string) error {
			if kind == Kind {
				forgetTaxonomies()
				forced.Store(true)
				job.Soon(settle)
			}
			return nil
		}),
		core.OnDocumentLinksChanged.On(func(*app.Ctx, struct{}) error {
			job.Soon(settle)
			return nil
		}),
	}
	return func() {
		for _, remove := range removals {
			remove()
		}
	}
}

// Sweep reads every enabled connection's view into the cache and removes uploads that finished long ago.
func Sweep(ctx context.Context, c *app.Ctx) error {
	if _, err := syncAll(ctx, c, forced.Swap(false)); err != nil {
		return err
	}
	_, err := core.PruneFinishedUploads(c)
	return err
}
