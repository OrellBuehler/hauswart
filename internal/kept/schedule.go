package kept

import (
	"context"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/jobs"
	"github.com/orellbuehler/hauswart/internal/row"
)

// A burst of changes causes one pass.
const kickDelay = 2 * time.Second

var (
	syncJob = &jobs.Job{Name: "kept.scheduler", First: 45 * time.Second, Every: 30 * time.Minute, Run: SweepSync}
	// The links are written on demand; the regular pass finds nothing to do.
	linkJob = &jobs.Job{Name: "kept.links", First: time.Hour, Every: time.Hour, Run: SweepLinks}

	// Jobs is what the adapter does on its own.
	Jobs = []*jobs.Job{syncJob, linkJob}

	// forced: a connection was just saved, so the next pass also tries those that are backing off.
	forced atomic.Bool

	pendingMu sync.Mutex
	// pending is the connections whose entries changed since the last link pass.
	pending = map[string]bool{}
)

func connectionChanged(c *app.Ctx, changed string) error {
	if changed == kind {
		c.DB.AfterCommit(func() {
			forced.Store(true)
			syncJob.Soon(kickDelay)
		})
	}
	return nil
}

func enabledConnection(c *app.Ctx, id string) (*row.Connection, error) {
	return db.Find[row.Connection](c.DB, "WHERE id = ? AND kind = ? AND enabled = 1", id, kind)
}

func linksPending(c *app.Ctx, connectionID string) error {
	conn, err := enabledConnection(c, connectionID)
	if err != nil || conn == nil {
		return err
	}
	c.DB.AfterCommit(func() {
		pendingMu.Lock()
		pending[connectionID] = true
		pendingMu.Unlock()
		linkJob.Soon(kickDelay)
	})
	return nil
}

// SweepSync syncs every enabled connection (one that failed backs off) and archives the tasks of long settled bills.
func SweepSync(ctx context.Context, c *app.Ctx) error {
	force := forced.Swap(false)
	connections, err := core.EnabledConnections(c, kind)
	if err != nil {
		return err
	}
	for _, conn := range connections {
		if !force && !core.DueForAttempt(conn, c.Now, 0) {
			continue
		}
		if _, err := syncConnection(ctx, c, conn); err != nil {
			return err
		}
	}
	_, err = core.ArchiveSettledBillTasks(c)
	return err
}

// SweepLinks writes and removes the back-links of the connections whose entries changed.
func SweepLinks(ctx context.Context, c *app.Ctx) error {
	pendingMu.Lock()
	ids := slices.Sorted(maps.Keys(pending))
	clear(pending)
	pendingMu.Unlock()
	for _, id := range ids {
		conn, err := enabledConnection(c, id)
		if err != nil {
			return err
		}
		if conn == nil {
			continue
		}
		r := &run{c: c, conn: *conn, stats: newStats()}
		if err = r.open(); err == nil {
			err = r.syncLinks(ctx)
		}
		if err != nil {
			logFailure("kept.links_failed", err)
		}
	}
	return nil
}
