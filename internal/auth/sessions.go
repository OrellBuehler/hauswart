package auth

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const (
	sessionLifetimeMS = 30 * dayMS
	sessionRefreshMS  = 15 * dayMS
	// SessionMaxLifetimeMS: a session ends this long after login however often it is used.
	SessionMaxLifetimeMS = 180 * dayMS
)

// receivesNoPush is for deleting sessions that ran out: one whose device receives web push stays as a row (it signs
// nobody in any more), because the subscription goes with it. Ending a session on purpose deletes both.
const receivesNoPush = "NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE session_id = sessions.id)"

func CreateSession(s *db.Session, userID string, now int64) (token string, session app.SessionInfo, err error) {
	token = secrets.Token()
	session = app.SessionInfo{ID: secrets.Hash(token), ExpiresAt: dates.Instant(now + sessionLifetimeMS)}
	_, err = db.Insert[row.Session](s, db.Set{"id": session.ID, "user_id": userID, "expires_at": session.ExpiresAt, "created_at": dates.Instant(now)})
	return token, session, err
}

// ValidateSession is the caller behind a session token, nil when it is unknown or over. refreshed says that its end moved
// and the cookie should be sent again.
func ValidateSession(s *db.Session, token string, now int64) (p *app.Principal, refreshed bool, err error) {
	id := secrets.Hash(token)
	found, err := db.QueryOne[struct {
		Session row.Session
		User    row.User
	}](s, "SELECT "+row.SessionTable.Cols("s")+", "+row.UserTable.Cols("u")+
		" FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?", id)
	if err != nil || found == nil {
		return nil, false, err
	}
	lastValid := int64(found.Session.CreatedAt) + SessionMaxLifetimeMS
	expires := int64(found.Session.ExpiresAt)
	if expires <= now || lastValid <= now {
		_, err := db.Delete[row.Session](s, "WHERE id = ? AND "+receivesNoPush, id)
		return nil, false, err
	}
	if expires-now < sessionRefreshMS {
		expires, refreshed = min(now+sessionLifetimeMS, lastValid), true
		if _, err := db.Update[row.Session](s, db.Set{"expires_at": dates.Instant(expires)}, "WHERE id = ?", id); err != nil {
			return nil, false, err
		}
	}
	user := Caller(found.User)
	return &app.Principal{
		User:    user,
		Session: &app.SessionInfo{ID: id, ExpiresAt: dates.Instant(expires)},
		Scopes:  app.EffectiveScopes(user.Role, nil, true),
	}, refreshed, nil
}

func InvalidateSession(s *db.Session, id string) error {
	_, err := db.Delete[row.Session](s, "WHERE id = ?", id)
	return err
}

type Login struct {
	User    app.User
	Token   string
	Session app.SessionInfo
}

// IssueLogin makes a session for a user whose credentials were verified.
func IssueLogin(c *app.Ctx, userID string) (login Login, err error) {
	user, err := db.Get[row.User](c.DB, userID)
	if err != nil {
		return login, err
	}
	if user == nil {
		return login, errUserNotFound()
	}
	if _, err := db.Delete[row.Session](c.DB, "WHERE expires_at < ? AND "+receivesNoPush, c.Now); err != nil {
		return login, err
	}
	login.User = Caller(*user)
	login.Token, login.Session, err = CreateSession(c.DB, user.ID, c.Now)
	return login, err
}

// codeBehind splits a password that ends in six digits. That is how a released app that has no field for the code signs
// in to an account with two-step sign-in.
func codeBehind(password string) (before, code string, ok bool) {
	at := len(password) - 6
	if at < 1 || !totpCodeRE.MatchString(password[at:]) {
		return "", "", false
	}
	return password[:at], password[at:], true
}

// VerifyCredentials is the user of a name, a password and, for an account with two-step sign-in, the code; nil when name
// or password is wrong (which one cannot be told, not from the time it takes either). The error is a 429 once too many
// failed, or the 400 that says the code is missing or wrong.
func VerifyCredentials(c *app.Ctx, username, password string, code *string, address string) (*app.User, error) {
	release, err := LoginLimiter.Acquire(username, address)
	if err != nil {
		return nil, err
	}
	user, err := db.Find[row.User](c.DB, "WHERE username = ?", username)
	if err != nil {
		return nil, err
	}
	matches := func(candidate string) bool {
		if user == nil {
			VerifyPassword(candidate, dummyHash)
			return false
		}
		return VerifyPassword(candidate, user.PasswordHash)
	}
	var appCode string
	ok := matches(password)
	if !ok && code == nil {
		// The second check runs for every such password, so its time says nothing about the account.
		if before, digits, split := codeBehind(password); split && matches(before) {
			on, err := confirmedTwoFactor(c.DB, user.ID)
			if err != nil {
				return nil, err
			}
			if on != nil {
				ok, appCode = true, digits
			}
		}
	}
	if user == nil {
		logAttempt("login_failed", nil)
		return nil, nil
	}
	if !ok {
		logAttempt("login_failed", &user.ID)
		return nil, nil
	}
	release()
	if appCode != "" {
		err = requireAppCode(c, user, appCode, address)
	} else {
		err = requireSecondFactor(c, user, code, address)
	}
	if err != nil {
		return nil, err
	}
	logAttempt("login_succeeded", &user.ID)
	caller := Caller(*user)
	return &caller, nil
}

// ChangePassword is a person changing their own password; .claude/rules/auth-api.md says what it ends. keepSession is the
// session making the change.
func ChangePassword(c *app.Ctx, current, next, keepSession, address string) error {
	user, err := checkOwnPassword(c, c.User.ID, current, address)
	if err != nil {
		return err
	}
	if user == nil {
		logAttempt("password_change_failed", &c.User.ID)
		return errWrongCurrentPassword()
	}
	hash := HashPassword(next)
	return c.Tx(func() error {
		// Only if it is still the hash that was checked: a reset that landed in between is not overwritten.
		changed, err := db.Update[row.User](c.DB, db.Set{"password_hash": hash}, "WHERE id = ? AND password_hash = ?", user.ID, user.PasswordHash)
		if err != nil {
			return err
		}
		if len(changed) == 0 {
			return errWrongCurrentPassword()
		}
		if _, err := db.Delete[row.Session](c.DB, "WHERE user_id = ? AND id != ?", user.ID, keepSession); err != nil {
			return err
		}
		return LogEvent(c.DB, "password_changed", user.ID, user.ID)
	})
}
