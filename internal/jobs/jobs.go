// Package jobs runs what the server does on its own: a pass now and then, or soon after something happened.
package jobs

import (
	"context"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// Job is work done again and again. Its passes never overlap, and one that fails is logged and tried again at the next.
type Job struct {
	// Name starts the log line of a failure: `<Name>_failed`.
	Name string
	// First is how long after the start the first pass is, Every the time between two.
	First, Every time.Duration
	Run          func(ctx context.Context, c *app.Ctx) error

	once sync.Once
	soon chan time.Duration
}

func (j *Job) requests() chan time.Duration {
	j.once.Do(func() { j.soon = make(chan time.Duration, 1) })
	return j.soon
}

// Soon asks for a pass after a pause. Another call moves it, so a burst of changes makes one pass; one during a pass is
// followed by another.
func (j *Job) Soon(pause time.Duration) {
	for {
		select {
		case j.requests() <- pause:
			return
		case <-j.requests():
		}
	}
}

// Asked takes back what Soon asked for, for a test of a job that does not run.
func (j *Job) Asked() (pause time.Duration, ok bool) {
	select {
	case pause = <-j.requests():
		return pause, true
	default:
		return 0, false
	}
}

func (j *Job) loop(ctx context.Context) {
	regular, asked := time.NewTimer(j.First), time.NewTimer(0)
	asked.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case pause := <-j.requests():
			asked.Reset(pause)
			continue
		case <-asked.C:
		case <-regular.C:
			regular.Reset(j.Every)
		}
		j.pass(ctx)
	}
}

func (j *Job) pass(ctx context.Context) {
	defer func() {
		if p := recover(); p != nil {
			logs.Panic(j.Name+"_failed", p)
		}
	}()
	if err := j.Run(ctx, app.Background()); err != nil && ctx.Err() == nil {
		logs.Error(j.Name+"_failed", err)
	}
}

// Start runs jobs until ctx ends; the function it returns waits for the passes that are going on then.
func Start(ctx context.Context, jobs ...*Job) (wait func()) {
	var running sync.WaitGroup
	for _, j := range jobs {
		running.Go(func() { j.loop(ctx) })
	}
	return running.Wait
}
