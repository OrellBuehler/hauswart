package auth

import (
	"regexp"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const (
	recoveryCodeCount = 10
	recoveryCodeBytes = 10
)

var (
	totpCodeRE     = regexp.MustCompile(`^\d{6}$`)
	recoveryCodeRE = regexp.MustCompile(`^[a-z2-7]{16}$`)
)

// confirmedTwoFactor is the row of a user with two-step sign-in, nil when it is off or only being set up.
func confirmedTwoFactor(s *db.Session, userID string) (*row.TwoFactor, error) {
	return db.Find[row.TwoFactor](s, "WHERE user_id = ? AND confirmed_at IS NOT NULL", userID)
}

func TwoFactorStatus(s *db.Session, userID string) (out contract.SecurityTwoFactor, err error) {
	on, err := confirmedTwoFactor(s, userID)
	if err != nil {
		return out, err
	}
	if on != nil {
		out.Enabled, out.EnabledAt = true, on.ConfirmedAt
	}
	out.RecoveryCodesLeft, err = db.Count[row.RecoveryCode](s, "WHERE user_id = ? AND used_at IS NULL", userID)
	return out, err
}

// newRecoveryCodes replaces the user's recovery codes. The codes are returned once and only their hashes stored.
func newRecoveryCodes(s *db.Session, userID string) ([]string, error) {
	if _, err := db.Delete[row.RecoveryCode](s, "WHERE user_id = ?", userID); err != nil {
		return nil, err
	}
	out := make([]string, recoveryCodeCount)
	for i := range out {
		code := strings.ToLower(randomBase32(recoveryCodeBytes))
		if _, err := db.Insert[row.RecoveryCode](s, db.Set{"user_id": userID, "code_hash": secrets.Hash(code)}); err != nil {
			return nil, err
		}
		out[i] = code[:4] + "-" + code[4:8] + "-" + code[8:12] + "-" + code[12:]
	}
	return out, nil
}

// StartTwoFactor is step 1: a new secret for the authenticator app. Nothing changes at sign-in before EnableTwoFactor.
func StartTwoFactor(c *app.Ctx, userID, password, address string) (out contract.TwoFactorSetup, err error) {
	user, err := confirmPassword(c, userID, password, address)
	if err != nil {
		return out, err
	}
	secret := randomBase32(totpSecretBytes)
	encrypted, err := secrets.Encrypt(secret)
	if err != nil {
		return out, err
	}
	stored, err := db.InsertOr[row.TwoFactor](c.DB, db.Set{"user_id": user.ID, "secret": encrypted},
		"ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, last_used_step = NULL, updated_at = excluded.updated_at"+
			" WHERE confirmed_at IS NULL")
	if err != nil {
		return out, err
	}
	if stored == nil {
		return out, app.Conflict("Two-step sign-in is already on")
	}
	return contract.TwoFactorSetup{Secret: secret, Uri: totpURI(secret, user.Username)}, nil
}

// EnableTwoFactor is step 2: a code proves that the app has the secret. It switches two-step sign-in on and returns the
// recovery codes.
func EnableTwoFactor(c *app.Ctx, userID, code string) (codes []string, err error) {
	notBeingSetUp := app.Conflict("Two-step sign-in is not being set up")
	pending, err := db.Find[row.TwoFactor](c.DB, "WHERE user_id = ?", userID)
	if err != nil {
		return nil, err
	}
	if pending == nil || pending.ConfirmedAt != nil {
		return nil, notBeingSetUp
	}
	secret, err := secrets.Decrypt(pending.Secret)
	if err != nil {
		return nil, err
	}
	step, ok, err := matchTotp(secret, strings.Map(func(r rune) rune {
		if js.Trim(string(r)) == "" {
			return -1
		}
		return r
	}, code), c.Now)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, app.InvalidField("code", "The code is wrong.")
	}
	err = c.Tx(func() error {
		confirmed, err := db.Update[row.TwoFactor](c.DB, db.Set{"confirmed_at": c.Instant(), "last_used_step": step},
			"WHERE user_id = ? AND secret = ? AND confirmed_at IS NULL", userID, pending.Secret)
		if err != nil {
			return err
		}
		if len(confirmed) == 0 {
			return notBeingSetUp
		}
		codes, err = newRecoveryCodes(c.DB, userID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return codes, LogEvent(c.DB, "two_factor_enabled", userID, userID)
}

func DisableTwoFactor(c *app.Ctx, userID, password, address string) error {
	if _, err := confirmPassword(c, userID, password, address); err != nil {
		return err
	}
	return turnOffTwoFactor(c, userID)
}

func turnOffTwoFactor(c *app.Ctx, userID string) error {
	var was bool
	err := c.Tx(func() (err error) {
		was, err = clearTwoFactor(c.DB, userID)
		return err
	})
	if err != nil || !was {
		return err
	}
	return LogEvent(c.DB, "two_factor_disabled", userID, userID)
}

func RenewRecoveryCodes(c *app.Ctx, userID, password, address string) (codes []string, err error) {
	if _, err := confirmPassword(c, userID, password, address); err != nil {
		return nil, err
	}
	err = c.Tx(func() error {
		on, err := confirmedTwoFactor(c.DB, userID)
		if err != nil {
			return err
		}
		if on == nil {
			return app.Conflict("Two-step sign-in is off")
		}
		codes, err = newRecoveryCodes(c.DB, userID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return codes, LogEvent(c.DB, "recovery_codes_renewed", userID, userID)
}

// clearTwoFactor removes the secret and the recovery codes, and says whether two-step sign-in was on.
func clearTwoFactor(s *db.Session, userID string) (was bool, err error) {
	on, err := confirmedTwoFactor(s, userID)
	if err != nil {
		return false, err
	}
	if _, err := db.Delete[row.TwoFactor](s, "WHERE user_id = ?", userID); err != nil {
		return false, err
	}
	_, err = db.Delete[row.RecoveryCode](s, "WHERE user_id = ?", userID)
	return on != nil, err
}

// clearSignInMethods leaves the password as the only way in: after an administrator reset it, nothing that somebody else
// may have added to the account, or that its owner has lost, may remain.
func clearSignInMethods(s *db.Session, userID string) error {
	if _, err := clearTwoFactor(s, userID); err != nil {
		return err
	}
	_, err := db.Delete[row.Passkey](s, "WHERE user_id = ?", userID)
	return err
}

// ResetTwoFactorOf is the way back for the only administrator (HAUSWART_TWO_FACTOR_RESET). It runs at start and does
// nothing for an account without two-step sign-in.
func ResetTwoFactorOf(c *app.Ctx, username string) error {
	user, err := db.Find[row.User](c.DB, "WHERE username = ?", strings.ToLower(username))
	if err != nil {
		return err
	}
	if user == nil {
		logs.Warn("auth.two_factor_reset_unknown_user", "setting", "HAUSWART_TWO_FACTOR_RESET")
		return nil
	}
	return turnOffTwoFactor(c, user.ID)
}

// useTotpCode takes a code of the app. It works once: the step only grows, compared in the statement so that a code that
// arrives twice at once is taken once.
func useTotpCode(c *app.Ctx, on *row.TwoFactor, code string) (bool, error) {
	secret, err := secrets.Decrypt(on.Secret)
	if err != nil {
		return false, err
	}
	step, ok, err := matchTotp(secret, code, c.Now)
	if err != nil || !ok {
		return false, err
	}
	used, err := db.Update[row.TwoFactor](c.DB, db.Set{"last_used_step": step},
		"WHERE user_id = ? AND (last_used_step IS NULL OR last_used_step < ?)", on.UserID, step)
	return len(used) > 0, err
}

func useRecoveryCode(c *app.Ctx, userID, code string) (bool, error) {
	used, err := db.Update[row.RecoveryCode](c.DB, db.Set{"used_at": c.Instant()},
		"WHERE user_id = ? AND code_hash = ? AND used_at IS NULL", userID, secrets.Hash(code))
	if err != nil || len(used) == 0 {
		return false, err
	}
	return true, LogEvent(c.DB, "recovery_code_used", userID, userID)
}

// secondFactorError is the refusal of a sign-in whose password was right. Clients read `details.code`. The text is for
// released apps that do not know it: they show the form error as it is, so it says what to do there.
func secondFactorError(problem, locale string) error {
	key := "auth_code_wrong"
	if problem == contract.SecondFactorProblemSecondFactorRequired {
		key = "auth_code_behind_password"
	}
	text := i18n.T(locale, key)
	return app.Invalid(text).With(map[string]any{"code": problem,
		"body": map[string]any{"formErrors": []string{text}, "fieldErrors": map[string]any{}}})
}

// requireSecondFactor is the second step after the right password: a code of the app or a recovery code. It returns nil
// when that is right, or when the account has no two-step sign-in.
func requireSecondFactor(c *app.Ctx, user *row.User, code *string, address string) error {
	if code == nil {
		return checkSecondFactor(c, user, address, nil)
	}
	plain := strings.ToLower(strings.Map(func(r rune) rune {
		if r == '-' || js.Trim(string(r)) == "" {
			return -1
		}
		return r
	}, *code))
	return checkSecondFactor(c, user, address, func(on *row.TwoFactor) (bool, error) {
		if totpCodeRE.MatchString(plain) {
			return useTotpCode(c, on, plain)
		}
		if recoveryCodeRE.MatchString(plain) {
			return useRecoveryCode(c, user.ID, plain)
		}
		return false, nil
	})
}

// requireAppCode is requireSecondFactor for the digits behind a password, which are never a recovery code.
func requireAppCode(c *app.Ctx, user *row.User, digits, address string) error {
	return checkSecondFactor(c, user, address, func(on *row.TwoFactor) (bool, error) { return useTotpCode(c, on, digits) })
}

// checkSecondFactor asks use whether the given code is right; without use there was none.
func checkSecondFactor(c *app.Ctx, user *row.User, address string, use func(on *row.TwoFactor) (bool, error)) error {
	on, err := confirmedTwoFactor(c.DB, user.ID)
	if err != nil || on == nil {
		return err
	}
	if use == nil {
		return secondFactorError(contract.SecondFactorProblemSecondFactorRequired, user.Locale)
	}
	release, err := SecondFactorLimiter.Acquire(user.Username, address)
	if err != nil {
		return err
	}
	ok, err := use(on)
	if err != nil {
		return err
	}
	if !ok {
		// Somebody who is not the owner may know the password.
		logs.Info("auth.second_factor_failed", "userId", user.ID)
		return secondFactorError(contract.SecondFactorProblemSecondFactorInvalid, user.Locale)
	}
	release()
	return nil
}
