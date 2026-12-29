// Package app is what every service works with: the context of a request or job, the caller, and the errors the API knows.
package app

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
)

// Ctx is what a service needs from a request or a job. It belongs to one goroutine.
type Ctx struct {
	DB *db.Session
	// Now is the instant to work as of, in milliseconds since the epoch.
	Now int64
	// Today is the date of Now in the household time zone.
	Today string
	// User is the caller; nil in jobs and for anonymous callers of public endpoints.
	User      *User
	Principal *Principal
}

// New is a context at an instant, without a caller.
func New(s *db.Session, now int64) *Ctx {
	return &Ctx{DB: s, Now: now, Today: config.Today(now)}
}

// Background is a context for a job: the database of the process, now.
func Background() *Ctx { return New(db.Current().Session(), clock.Now()) }

// Fork is the same context for another goroutine, outside of any transaction.
func (c *Ctx) Fork() *Ctx {
	copied := *c
	copied.DB = c.DB.Fork()
	return &copied
}

// Tx runs fn in one write transaction; see db.Session.Tx.
func (c *Ctx) Tx(fn func() error) error { return c.DB.Tx(fn) }

// Instant is Now for a column or an answer.
func (c *Ctx) Instant() dates.Instant { return dates.Instant(c.Now) }

// UserID is the id of the caller, nil without one.
func (c *Ctx) UserID() *string {
	if c.User == nil {
		return nil
	}
	return &c.User.ID
}

type User struct {
	ID          string
	Username    string
	DisplayName *string
	Role        string
	Locale      string
}

type SessionInfo struct {
	// ID is the SHA-256 of the session token, never the token itself.
	ID        string
	ExpiresAt dates.Instant
}

type TokenInfo struct {
	ID   string
	Kind string
	Name string
	// Scopes granted at creation; the principal's are capped by the owner's role.
	Scopes []string
	// ExpiresAt is nil for a token that never ends.
	ExpiresAt *dates.Instant
}

// Principal is who is calling: a browser session or a bearer token, with the scopes they may use.
type Principal struct {
	User    User
	Session *SessionInfo
	Token   *TokenInfo
	Scopes  []string
}

// Auth is `session` or `token`.
func (p *Principal) Auth() string {
	if p.Token != nil {
		return "token"
	}
	return "session"
}

func (p *Principal) Has(scope string) bool { return p != nil && slices.Contains(p.Scopes, scope) }

// RequireScopes refuses a caller who lacks one of the scopes.
func (p *Principal) RequireScopes(scopes ...string) error {
	missing := []string{}
	for _, s := range scopes {
		if !p.Has(s) {
			missing = append(missing, s)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	return Forbidden("Insufficient scope").With(map[string]any{"missingScopes": missing})
}

// EffectiveScopes caps the granted scopes by the role, so demoting an administrator also strips `admin` from their
// tokens. A session (all) gets everything the role allows.
func EffectiveScopes(role string, granted []string, all bool) []string {
	out := []string{}
	for _, s := range contract.Scopes {
		if (role == contract.UserRoleAdmin || s != "admin") && (all || slices.Contains(granted, s)) {
			out = append(out, s)
		}
	}
	return out
}
