package jobs

import (
	"context"
	"errors"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestJobs(t *testing.T) {
	defer db.SetCurrent(db.SetCurrent(golden.NewDB(t)))
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		var at []int
		job := &Job{Name: "test", First: 10 * time.Second, Every: time.Minute}
		job.Run = func(context.Context, *app.Ctx) error {
			at = append(at, int(time.Since(start).Seconds()))
			switch len(at) {
			case 1:
				return errors.New("no luck")
			case 2:
				panic("no luck at all")
			case 3:
				// Asked for while it is going on: once more afterwards.
				job.Soon(time.Second)
				time.Sleep(5 * time.Second)
			}
			return nil
		}
		ctx, stop := context.WithCancel(t.Context())
		wait := Start(ctx, job)
		time.Sleep(80 * time.Second) // 10, 70
		job.Soon(3 * time.Second)
		time.Sleep(2 * time.Second)
		job.Soon(3 * time.Second) // 85 instead of 83, until 90, then 91
		time.Sleep(60 * time.Second)
		stop()
		wait()
		if want := []int{10, 70, 85, 91, 130}; !slices.Equal(at, want) {
			t.Errorf("passes at %v, wanted %v", at, want)
		}
	})
}
