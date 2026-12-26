// Package clock is the time the server works as of; tests set it.
package clock

import (
	"sync/atomic"
	"time"
)

var fixed atomic.Int64

// Now is the current time in milliseconds since the epoch.
func Now() int64 {
	if at := fixed.Load(); at != 0 {
		return at
	}
	return time.Now().UnixMilli()
}

// Set stops the clock at ms; 0 lets it run again. Tests only.
func Set(ms int64) { fixed.Store(ms) }
