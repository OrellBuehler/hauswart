package auth

import (
	"fmt"
	"slices"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/dates"
)

const (
	minuteMS       = 60_000
	windowMS       = 15 * minuteMS
	sweepThreshold = 5000
)

// hits is the moments something happened within a window, per key.
type hits struct {
	mu     sync.Mutex
	window int64
	at     map[string][]int64
}

func (h *hits) recent(key string, now int64) []int64 {
	list := slices.DeleteFunc(h.at[key], func(t int64) bool { return t <= now-h.window })
	if len(list) == 0 {
		delete(h.at, key)
	} else {
		h.at[key] = list
	}
	return list
}

func (h *hits) sweep(now int64) {
	if len(h.at) <= sweepThreshold {
		return
	}
	for key := range h.at {
		h.recent(key, now)
	}
}

// blockedFor is how long until one more of max is allowed, 0 when it is now.
func (h *hits) blockedFor(key string, max int, now int64) int64 {
	list := h.recent(key, now)
	if len(list) < max {
		return 0
	}
	return list[len(list)-max] + h.window - now
}

func (h *hits) removeOne(key string, at int64) {
	list := h.at[key]
	if i := slices.Index(list, at); i >= 0 {
		h.at[key] = slices.Delete(list, i, i+1)
	}
}

func (h *hits) Reset() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.at = map[string][]int64{}
}

// GuessLimiter counts failed guesses: per name and address (tight), per address, and per name across all addresses
// (looser). An attempt is reserved before the slow check and refunded on success, so parallel guesses cannot slip past.
type GuessLimiter struct {
	hits
	perNameAddress, perAddress, perName int
}

func newGuessLimiter(window int64, perNameAddress, perAddress, perName int) *GuessLimiter {
	l := &GuessLimiter{perNameAddress: perNameAddress, perAddress: perAddress, perName: perName}
	l.window, l.at = window, map[string][]int64{}
	return l
}

// Acquire reserves an attempt; call release after a successful one.
func (l *GuessLimiter) Acquire(name, address string) (release func(), err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := clock.Now()
	both, byAddress, byName := "u|"+address+"|"+name, "ip|"+address, "n|"+name
	wait := max(l.blockedFor(both, l.perNameAddress, now), l.blockedFor(byAddress, l.perAddress, now), l.blockedFor(byName, l.perName, now))
	if wait > 0 {
		return nil, TooManyAttempts(wait)
	}
	l.sweep(now)
	for _, key := range []string{both, byAddress, byName} {
		l.at[key] = append(l.at[key], now)
	}
	return func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.removeOne(byAddress, now)
		l.removeOne(byName, now)
		delete(l.at, both)
	}, nil
}

// TooManyAttempts is the 429 of a spent budget of guesses.
func TooManyAttempts(retryAfterMS int64) *app.Error {
	minutes := max(1, (retryAfterMS+minuteMS-1)/minuteMS)
	unit := "minutes"
	if minutes == 1 {
		unit = "minute"
	}
	return app.RateLimited(fmt.Sprintf("Too many attempts, try again in %d %s.", minutes, unit), retryAfterMS)
}

// RequestLimiter allows max hits per key within its window.
type RequestLimiter struct {
	hits
	max int
}

func newRequestLimiter(max int, window int64) *RequestLimiter {
	l := &RequestLimiter{max: max}
	l.window, l.at = window, map[string][]int64{}
	return l
}

// Hit counts a request; the error is the 429 when it is one too many.
func (l *RequestLimiter) Hit(key string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := clock.Now()
	if wait := l.blockedFor(key, l.max, now); wait > 0 {
		return app.RateLimited("Too many requests, slow down.", wait)
	}
	l.sweep(now)
	l.at[key] = append(l.at[key], now)
	return nil
}

// Peek is Hit without counting.
func (l *RequestLimiter) Peek(key string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if wait := l.blockedFor(key, l.max, clock.Now()); wait > 0 {
		return app.RateLimited("Too many requests, slow down.", wait)
	}
	return nil
}

var (
	// LoginLimiter: login, device-token login and the password change share one budget.
	LoginLimiter = newGuessLimiter(windowMS, 5, 20, 20)
	// SecondFactorLimiter counts wrong codes of the second step. Only the right password gets that far, so the budget is
	// small: 10 an hour per account from all addresses together.
	SecondFactorLimiter = newGuessLimiter(60*minuteMS, 10, 20, 10)
	// GuestPINLimiter counts wrong guest PINs per link and address, per address and per link.
	GuestPINLimiter = newGuessLimiter(windowMS, 5, 20, 10)

	// TokenRequests are requests per bearer token (by its id).
	TokenRequests = newRequestLimiter(300, minuteMS)
	// PublicRequests are state-changing requests per address on public endpoints.
	PublicRequests = newRequestLimiter(30, minuteMS)
	// PreviewRequests are Markdown previews per user.
	PreviewRequests = newRequestLimiter(60, minuteMS)
	// CostImports are spreadsheet imports per user.
	CostImports = newRequestLimiter(20, minuteMS)
	// ShareRequests are requests per address on the calendar feeds and guest pages, ShareTokenRequests per link.
	ShareRequests      = newRequestLimiter(240, minuteMS)
	ShareTokenRequests = newRequestLimiter(120, minuteMS)
	// ShareMisses are unknown or ended share links per address.
	ShareMisses = newRequestLimiter(20, windowMS)
)

// ResetLimiters forgets all counters. Tests only.
func ResetLimiters() {
	for _, l := range []interface{ Reset() }{LoginLimiter, SecondFactorLimiter, GuestPINLimiter, TokenRequests, PublicRequests,
		PreviewRequests, CostImports, ShareRequests, ShareTokenRequests, ShareMisses} {
		l.Reset()
	}
}

const dayMS = dates.DayMS
