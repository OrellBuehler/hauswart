package auth

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

// checkOwnPassword is a signed-in person when the password is theirs, nil when it is wrong. A wrong one counts against the
// failure budget of sign-in; the error is a 429 once that is spent.
func checkOwnPassword(c *app.Ctx, userID, password, address string) (*row.User, error) {
	user, err := db.Get[row.User](c.DB, userID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		return nil, errUserNotFound()
	}
	release, err := LoginLimiter.Acquire(user.Username, address)
	if err != nil || !VerifyPassword(password, user.PasswordHash) {
		return nil, err
	}
	release()
	return user, nil
}

// A field error, never a 401: that reads as an expired session.
func errWrongCurrentPassword() error {
	return app.InvalidField("currentPassword", "The current password is wrong.")
}

// confirmPassword is the step before a change to how an account signs in: the password again.
func confirmPassword(c *app.Ctx, userID, password, address string) (*row.User, error) {
	user, err := checkOwnPassword(c, userID, password, address)
	if err == nil && user == nil {
		logs.Info("auth.password_confirm_failed", "userId", userID)
		err = errWrongCurrentPassword()
	}
	return user, err
}
