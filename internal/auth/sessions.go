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
		return nil, false, InvalidateSession(s, id)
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
	if _, err := db.Delete[row.Session](c.DB, "WHERE expires_at < ?", c.Now); err != nil {
		return login, err
	}
	login.User = Caller(*user)
	login.Token, login.Session, err = CreateSession(c.DB, user.ID, c.Now)
	return login, err
}

// VerifyCredentials is the user of a name and password, nil when either is wrong (which one cannot be told, not from the
// time it takes either). The error is a 429 once too many failed. A future second factor slots in after this step.
func VerifyCredentials(c *app.Ctx, username, password, address string) (*app.User, error) {
	release, err := LoginLimiter.Acquire(username, address)
	if err != nil {
		return nil, err
	}
	user, err := db.Find[row.User](c.DB, "WHERE username = ?", username)
	if err != nil {
		return nil, err
	}
	if user == nil {
		VerifyPassword(password, dummyHash)
		logAttempt("login_failed", nil)
		return nil, nil
	}
	if !VerifyPassword(password, user.PasswordHash) {
		logAttempt("login_failed", &user.ID)
		return nil, nil
	}
	release()
	logAttempt("login_succeeded", &user.ID)
	caller := Caller(*user)
	return &caller, nil
}

// ChangePassword is a person changing their own password; .claude/rules/auth-api.md says what it ends. keepSession is the
// session making the change.
func ChangePassword(c *app.Ctx, current, next, keepSession, address string) error {
	wrong := app.InvalidField("currentPassword", "The current password is wrong.")
	user, err := db.Get[row.User](c.DB, c.User.ID)
	if err != nil {
		return err
	}
	if user == nil {
		return errUserNotFound()
	}
	release, err := LoginLimiter.Acquire(user.Username, address)
	if err != nil {
		return err
	}
	if !VerifyPassword(current, user.PasswordHash) {
		logAttempt("password_change_failed", &user.ID)
		return wrong
	}
	release()
	hash := HashPassword(next)
	return c.Tx(func() error {
		// Only if it is still the hash that was checked: a reset that landed in between is not overwritten.
		changed, err := db.Update[row.User](c.DB, db.Set{"password_hash": hash}, "WHERE id = ? AND password_hash = ?", user.ID, user.PasswordHash)
		if err != nil {
			return err
		}
		if len(changed) == 0 {
			return wrong
		}
		if _, err := db.Delete[row.Session](c.DB, "WHERE user_id = ? AND id != ?", user.ID, keepSession); err != nil {
			return err
		}
		return LogEvent(c.DB, "password_changed", user.ID, user.ID)
	})
}
