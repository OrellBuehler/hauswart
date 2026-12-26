package auth

import (
	"maps"
	"sync"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

type signInCode struct {
	userID, sessionID string
	expiresAt         int64
}

// signInCodes sign a phone in, by hash. In memory on purpose: they live for minutes, and a restart only means showing a
// new one.
var signInCodes = struct {
	sync.Mutex
	m map[string]signInCode
}{m: map[string]signInCode{}}

func dropCodes(gone func(signInCode) bool) {
	maps.DeleteFunc(signInCodes.m, func(_ string, c signInCode) bool { return gone(c) })
}

// CreateSignInCode is a one-time code for the user of this browser session. It replaces the session's previous one.
func CreateSignInCode(userID, sessionID string, now int64) (code string, expiresAt dates.Instant) {
	signInCodes.Lock()
	defer signInCodes.Unlock()
	dropCodes(func(c signInCode) bool { return c.sessionID == sessionID || c.expiresAt <= now })
	code = secrets.Random(16)
	c := signInCode{userID, sessionID, now + contract.SignInCodeLifetimeMs}
	signInCodes.m[secrets.Hash(code)] = c
	return code, dates.Instant(c.expiresAt)
}

// RedeemSignInCode uses a code up and returns whose it is: nil when it is unknown, used or over, or when the browser
// session that showed it has ended since (sign-out, password change or reset).
func RedeemSignInCode(s *db.Session, code string, now int64) (*row.User, error) {
	key := secrets.Hash(code)
	signInCodes.Lock()
	c, ok := signInCodes.m[key]
	delete(signInCodes.m, key)
	signInCodes.Unlock()
	var user *row.User
	if ok && c.expiresAt > now {
		var err error
		if user, err = db.Find[row.User](s, "WHERE id = ? AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND expires_at > ? AND created_at > ?)",
			c.userID, c.sessionID, now, now-SessionMaxLifetimeMS); err != nil {
			return nil, err
		}
	}
	if user == nil {
		logAttempt("login_failed", nil)
		return nil, nil
	}
	logAttempt("login_succeeded", &user.ID)
	return user, nil
}

// DropSignInCodes forgets the codes of a user whose devices are being signed out.
func DropSignInCodes(userID string) {
	signInCodes.Lock()
	defer signInCodes.Unlock()
	dropCodes(func(c signInCode) bool { return c.userID == userID })
}
