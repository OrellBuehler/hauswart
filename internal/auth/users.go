package auth

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

func errUserNotFound() error { return app.NewError(contract.ErrorCodeNotFound, "User not found.") }
func errSetupClosed() error {
	return app.NewError(contract.ErrorCodeSetupComplete, "Setup has already been completed.")
}

// Caller is the user of a row as the rest of the server sees them.
func Caller(u row.User) app.User {
	return app.User{ID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Role: u.Role, Locale: u.Locale}
}

func CountUsers(s *db.Session) (int64, error) { return db.Count[row.User](s, "") }

type NewUser struct {
	Username     string
	Password     string
	Role         string
	DisplayName  *string
	Locale       *string
	OwnershipBps *int64
}

func insertUser(s *db.Session, in NewUser, hash string) (user row.User, err error) {
	taken, err := db.Find[row.User](s, "WHERE username = ?", in.Username)
	if err != nil {
		return user, err
	}
	if taken != nil {
		return user, app.Conflict("Username is already taken.")
	}
	set := db.Set{"username": in.Username, "password_hash": hash, "role": in.Role, "display_name": in.DisplayName}
	if in.Locale != nil {
		set["locale"] = in.Locale
	}
	if in.OwnershipBps != nil {
		set["ownership_bps"] = in.OwnershipBps
	}
	return db.Insert[row.User](s, set)
}

func CreateUser(c *app.Ctx, in NewUser) (user row.User, err error) {
	hash := HashPassword(in.Password)
	err = c.Tx(func() error {
		user, err = insertUser(c.DB, in, hash)
		return err
	})
	return user, err
}

// CreateFirstAdmin is first-run setup: an administrator, only while there is no user. The cheap check runs before the slow
// hash, the one that counts in the same transaction as the insert.
func CreateFirstAdmin(c *app.Ctx, in NewUser) (user row.User, err error) {
	if n, err := CountUsers(c.DB); err != nil || n > 0 {
		return user, errorOr(err, errSetupClosed())
	}
	hash := HashPassword(in.Password)
	in.Role = contract.UserRoleAdmin
	err = c.Tx(func() error {
		if n, err := CountUsers(c.DB); err != nil || n > 0 {
			return errorOr(err, errSetupClosed())
		}
		user, err = insertUser(c.DB, in, hash)
		return err
	})
	return user, err
}

func errorOr(err, otherwise error) error {
	if err != nil {
		return err
	}
	return otherwise
}

func ListUsers(c *app.Ctx) ([]row.User, error) {
	return db.List[row.User](c.DB, "ORDER BY username")
}

type UserUpdate struct {
	User          row.User
	RoleChanged   bool
	PasswordReset bool
}

// UpdateUser is an administrator's edit of an account. The last administrator cannot be demoted. A password reset ends the
// account's sessions (except keepSession, the caller's own) and revokes its API tokens; resetting somebody else's also
// turns two-step sign-in off and removes the passkeys. Demoting an administrator revokes the tokens that hold the admin
// scope.
func UpdateUser(c *app.Ctx, id string, patch contract.UpdateUserRequest, keepSession string) (out UserUpdate, err error) {
	set := db.Set{}
	if patch.Role != nil {
		set["role"] = *patch.Role
	}
	if patch.DisplayName != nil {
		set["display_name"] = *patch.DisplayName
	}
	if patch.OwnershipBps != nil {
		set["ownership_bps"] = *patch.OwnershipBps
	}
	if patch.Password != nil {
		set["password_hash"] = HashPassword(*patch.Password)
		out.PasswordReset = true
	}
	err = c.Tx(func() error {
		target, err := db.Get[row.User](c.DB, id)
		if err != nil {
			return err
		}
		if target == nil {
			return errUserNotFound()
		}
		out.User = *target
		out.RoleChanged = patch.Role != nil && *patch.Role != target.Role
		demoted := out.RoleChanged && target.Role == contract.UserRoleAdmin
		if demoted {
			admins, err := db.Count[row.User](c.DB, "WHERE role = ?", contract.UserRoleAdmin)
			if err != nil {
				return err
			}
			if admins <= 1 {
				return app.Conflict("The last administrator cannot be demoted.")
			}
		}
		if len(set) > 0 {
			changed, err := db.UpdateOne[row.User](c.DB, set, "WHERE id = ?", id)
			if err != nil {
				return err
			}
			out.User = *changed
		}
		if out.PasswordReset {
			if _, err := db.Delete[row.Session](c.DB, "WHERE user_id = ? AND id != ?", id, keepSession); err != nil {
				return err
			}
			if _, err := RevokeUserTokens(c.DB, id, "", clock.Now()); err != nil || keepSession != "" {
				return err
			}
			return clearSignInMethods(c.DB, id)
		}
		if !demoted {
			return nil
		}
		tokens, err := db.List[row.APIToken](c.DB, "WHERE user_id = ? AND revoked_at IS NULL", id)
		if err != nil {
			return err
		}
		for _, t := range tokens {
			if slices.Contains(t.Scopes, contract.ScopeAdmin) {
				if _, err := db.Update[row.APIToken](c.DB, db.Set{"revoked_at": dates.Instant(clock.Now())}, "WHERE id = ?", t.ID); err != nil {
					return err
				}
			}
		}
		return forgetSignedOutApps(c.DB)
	})
	return out, err
}

// UpdateProfile is a user changing their own display name or language.
func UpdateProfile(c *app.Ctx, id string, displayName, locale *string) (row.User, error) {
	set := db.Set{}
	if displayName != nil {
		set["display_name"] = displayName
	}
	if locale != nil {
		set["locale"] = locale
	}
	user, err := db.UpdateOne[row.User](c.DB, set, "WHERE id = ?", id)
	if err != nil {
		return row.User{}, err
	}
	if user == nil {
		return row.User{}, errUserNotFound()
	}
	return *user, nil
}

// Directory is everyone's id, display name (the username when they have none) and ownership share.
func Directory(c *app.Ctx) ([]contract.DirectoryUser, error) {
	return db.Query[contract.DirectoryUser](c.DB,
		`SELECT id, coalesce(display_name, username), ownership_bps FROM users ORDER BY lower(coalesce(display_name, username))`)
}

// LogEvent records a security event: ids only, never secrets or credentials.
func LogEvent(s *db.Session, kind, userID, actorID string) error {
	if _, err := db.Insert[row.AuthEvent](s, db.Set{"type": kind, "user_id": userID, "actor_id": actorID}); err != nil {
		return err
	}
	logs.Info("auth."+kind, "userId", userID, "actorId", actorID)
	return nil
}

// logAttempt logs a sign-in without storing it; a failed one carries the user's id only when there is such a user. Never
// pass a name, address or password.
func logAttempt(outcome string, userID *string) {
	if userID == nil {
		logs.Info("auth." + outcome)
		return
	}
	logs.Info("auth."+outcome, "userId", *userID)
}

// RequireUser is a 404 when there is no such user.
func RequireUser(s *db.Session, id string) error {
	user, err := db.Get[row.User](s, id)
	if err == nil && user == nil {
		return app.NotFound("User")
	}
	return err
}
