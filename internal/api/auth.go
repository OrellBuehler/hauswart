package api

import (
	"crypto/sha256"
	"crypto/subtle"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type none = contract.None

func init() {
	bind(contract.OpSetupStatus, setupStatus)
	bind(contract.OpSetup, setup)
	bind(contract.OpAuthLogin, login)
	bind(contract.OpAuthPasskeyOptions, passkeyLoginOptions)
	bind(contract.OpAuthPasskey, passkeyLogin)
	bind(contract.OpAuthLogout, logout)
	bind(contract.OpAuthMe, me)
	bind(contract.OpAuthUpdateMe, updateMe)
	bind(contract.OpAuthChangePassword, changePassword)
	bind(contract.OpAuthToken, issueDeviceToken)
	bind(contract.OpAuthSignInCode, createSignInCode)
	bind(contract.OpAuthTokenFromCode, issueDeviceTokenFromCode)
	bind(contract.OpAuthRevokeToken, revokeCallingToken)
	bind(contract.OpTokensList, listTokens)
	bind(contract.OpTokensCreate, createToken)
	bind(contract.OpTokensRevoke, revokeToken)
	bind(contract.OpUsersList, listUsers)
	bind(contract.OpUsersCreate, createUser)
	bind(contract.OpUsersUpdate, updateUser)
	bind(contract.OpUsersDirectory, userDirectory)
	bind(contract.OpUsersRevokeTokens, revokeUserTokens)
}

func wireUser(u app.User) contract.User {
	return contract.User{ID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Role: u.Role, Locale: u.Locale}
}

func wireAdminUser(u row.User) contract.AdminUser {
	return contract.AdminUser{User: wireUser(auth.Caller(u)), OwnershipBps: u.OwnershipBps, CreatedAt: u.CreatedAt}
}

func setupStatus(r *Req[none, none, none]) (contract.SetupStatus, error) {
	n, err := auth.CountUsers(r.DB)
	return contract.SetupStatus{NeedsSetup: n == 0, TokenRequired: n == 0 && config.SetupToken() != ""}, err
}

func setup(r *Req[none, none, contract.SetupRequest]) (out contract.UserEnvelope, err error) {
	n, err := auth.CountUsers(r.DB)
	if err != nil {
		return out, err
	}
	if n > 0 {
		return out, app.NewError(contract.ErrorCodeSetupComplete, "Setup has already been completed.")
	}
	if expected := config.SetupToken(); expected != "" {
		given := ""
		if r.Body.SetupToken != nil {
			given = *r.Body.SetupToken
		}
		a, b := sha256.Sum256([]byte(given)), sha256.Sum256([]byte(expected))
		if subtle.ConstantTimeCompare(a[:], b[:]) != 1 {
			return out, app.Forbidden("Invalid setup token")
		}
	}
	user, err := auth.CreateFirstAdmin(r.Ctx, auth.NewUser{Username: r.Body.Username, Password: r.Body.Password,
		DisplayName: &r.Body.DisplayName, Locale: &r.Body.Locale})
	if err != nil {
		return out, err
	}
	if err := auth.LogEvent(r.DB, "setup_completed", user.ID, user.ID); err != nil {
		return out, err
	}
	token, session, err := auth.CreateSession(r.DB, user.ID, r.Now)
	if err != nil {
		return out, err
	}
	r.Call.setSessionCookie(token, session.ExpiresAt)
	r.Call.setLocaleCookie(user.Locale)
	return contract.UserEnvelope{User: wireUser(auth.Caller(user))}, nil
}

func invalidCredentials() error {
	return app.NewError(contract.ErrorCodeInvalidCredentials, "Invalid username or password")
}

func login(r *Req[none, none, contract.LoginRequest]) (out contract.UserEnvelope, err error) {
	user, err := auth.VerifyCredentials(r.Ctx, r.Body.Username, r.Body.Password, r.Body.Code, r.Call.Address())
	if err != nil {
		return out, err
	}
	if user == nil {
		return out, invalidCredentials()
	}
	return startSession(r.Ctx, r.Call, user.ID)
}

// startSession signs the browser in. A new sign-in replaces whatever session this browser had.
func startSession(c *app.Ctx, call *Call, userID string) (out contract.UserEnvelope, err error) {
	result, err := auth.IssueLogin(c, userID)
	if err != nil {
		return out, err
	}
	if c.Principal != nil && c.Principal.Session != nil {
		if err := auth.InvalidateSession(c.DB, c.Principal.Session.ID); err != nil {
			return out, err
		}
	}
	call.setSessionCookie(result.Token, result.Session.ExpiresAt)
	call.setLocaleCookie(result.User.Locale)
	return contract.UserEnvelope{User: wireUser(result.User)}, nil
}

func relyingParty(call *Call) auth.RelyingParty { return auth.RelyingPartyAt(call.Origin()) }

func passkeyLoginOptions(r *Req[none, none, none]) (contract.PasskeyRequestOptions, error) {
	return contract.PasskeyRequestOptions{Options: auth.PasskeyRequestOptions(r.Ctx, relyingParty(r.Call))}, nil
}

func passkeyLogin(r *Req[none, none, contract.PasskeySignInRequest]) (out contract.UserEnvelope, err error) {
	user, err := auth.VerifyPasskey(r.Ctx, relyingParty(r.Call), r.Body.Credential)
	if err != nil {
		return out, err
	}
	if user == nil {
		return out, app.NewError(contract.ErrorCodeInvalidCredentials, "This passkey is not accepted")
	}
	return startSession(r.Ctx, r.Call, user.ID)
}

func logout(r *Req[none, none, none]) (none, error) {
	r.Call.clearSessionCookie()
	if r.Principal.Session == nil {
		return none{}, nil
	}
	return none{}, auth.InvalidateSession(r.DB, r.Principal.Session.ID)
}

func me(r *Req[none, none, none]) (contract.MeResponse, error) {
	out := contract.MeResponse{User: wireUser(*r.User), Auth: r.Principal.Auth(), Scopes: r.Principal.Scopes}
	if t := r.Principal.Token; t != nil {
		out.TokenExpiresAt = schema.Maybe(t.ExpiresAt)
	}
	return out, nil
}

func updateMe(r *Req[none, none, contract.UpdateMeRequest]) (out contract.UserEnvelope, err error) {
	user, err := auth.UpdateProfile(r.Ctx, r.User.ID, r.Body.DisplayName, r.Body.Locale)
	if err != nil {
		return out, err
	}
	if r.Body.Locale != nil {
		r.Call.setLocaleCookie(*r.Body.Locale)
	}
	return contract.UserEnvelope{User: wireUser(auth.Caller(user))}, nil
}

func changePassword(r *Req[none, none, contract.ChangePasswordRequest]) (none, error) {
	return none{}, auth.ChangePassword(r.Ctx, r.Body.CurrentPassword, r.Body.NewPassword, r.Principal.Session.ID, r.Call.Address())
}

func issueDeviceToken(r *Req[none, none, contract.TokenRequest]) (out contract.TokenResponse, err error) {
	user, err := auth.VerifyCredentials(r.Ctx, r.Body.Username, r.Body.Password, r.Body.Code, r.Call.Address())
	if err != nil {
		return out, err
	}
	if user == nil {
		return out, invalidCredentials()
	}
	return issueMobileToken(r.Ctx, *user, r.Body.DeviceName, r.Body.Platform)
}

func issueMobileToken(c *app.Ctx, user app.User, name string, platform *string) (out contract.TokenResponse, err error) {
	if platform != nil {
		name += " (" + *platform + ")"
	}
	expires := dates.Instant(c.Now + auth.MobileTokenLifetimeMS)
	token, _, err := auth.CreateToken(c.DB, user.ID, contract.TokenKindMobile, name, contract.MobileTokenScopes, &expires)
	if err != nil {
		return out, err
	}
	return contract.TokenResponse{Token: token, ExpiresAt: expires, User: wireUser(user)}, auth.LogEvent(c.DB, "token_created", user.ID, user.ID)
}

func createSignInCode(r *Req[none, none, none]) (out contract.SignInCodeResponse, err error) {
	out.Code, out.ExpiresAt = auth.CreateSignInCode(r.User.ID, r.Principal.Session.ID, r.Now)
	return out, nil
}

func issueDeviceTokenFromCode(r *Req[none, none, contract.TokenFromCodeRequest]) (out contract.TokenResponse, err error) {
	user, err := auth.RedeemSignInCode(r.DB, r.Body.Code, r.Now)
	if err != nil {
		return out, err
	}
	if user == nil {
		return out, app.NewError(contract.ErrorCodeInvalidCredentials, "This code is not valid. Show a new one.")
	}
	return issueMobileToken(r.Ctx, auth.Caller(*user), r.Body.DeviceName, r.Body.Platform)
}

func revokeCallingToken(r *Req[none, none, none]) (none, error) {
	if r.Principal.Token == nil {
		return none{}, nil
	}
	if _, err := auth.RevokeToken(r.DB, r.User.ID, r.Principal.Token.ID, r.Now); err != nil {
		return none{}, err
	}
	return none{}, auth.LogEvent(r.DB, "token_revoked", r.User.ID, r.User.ID)
}

func wireToken(t row.APIToken) contract.APIToken {
	return contract.APIToken{ID: t.ID, Kind: t.Kind, Name: t.Name, Prefix: t.Prefix, Scopes: auth.KnownScopes(t.Scopes),
		LastUsedAt: t.LastUsedAt, ExpiresAt: t.ExpiresAt, CreatedAt: t.CreatedAt}
}

func listTokens(r *Req[none, none, none]) (contract.Page[contract.APIToken], error) {
	tokens, err := auth.ListTokens(r.DB, r.User.ID)
	return contract.PageOf(tokens, wireToken), err
}

func createToken(r *Req[none, none, contract.CreateTokenRequest]) (out contract.CreatedAPIToken, err error) {
	// A token can never carry more than its creator may do.
	if err := r.Principal.RequireScopes(r.Body.Scopes...); err != nil {
		return out, err
	}
	expires := r.Body.ExpiresAt.V
	if expires != nil && int64(*expires) <= r.Now {
		return out, app.InvalidField("expiresAt", "Must be in the future")
	}
	token, record, err := auth.CreateToken(r.DB, r.User.ID, r.Body.Kind, r.Body.Name, r.Body.Scopes, expires)
	if err != nil {
		return out, err
	}
	return contract.CreatedAPIToken{APIToken: wireToken(record), Token: token}, auth.LogEvent(r.DB, "token_created", r.User.ID, r.User.ID)
}

func revokeToken(r *Req[contract.IDParams, none, none]) (none, error) {
	ok, err := auth.RevokeToken(r.DB, r.User.ID, r.Params.ID, r.Now)
	if err != nil {
		return none{}, err
	}
	if !ok {
		return none{}, app.NotFound("Token")
	}
	return none{}, auth.LogEvent(r.DB, "token_revoked", r.User.ID, r.User.ID)
}

func listUsers(r *Req[none, none, none]) (contract.Page[contract.AdminUser], error) {
	users, err := auth.ListUsers(r.Ctx)
	return contract.PageOf(users, wireAdminUser), err
}

func createUser(r *Req[none, none, contract.CreateUserRequest]) (out contract.AdminUserEnvelope, err error) {
	user, err := auth.CreateUser(r.Ctx, auth.NewUser{Username: r.Body.Username, Password: r.Body.Password, Role: r.Body.Role,
		DisplayName: &r.Body.DisplayName, Locale: &r.Body.Locale, OwnershipBps: r.Body.OwnershipBps})
	if err != nil {
		return out, err
	}
	return contract.AdminUserEnvelope{User: wireAdminUser(user)}, auth.LogEvent(r.DB, "user_created", user.ID, r.User.ID)
}

func updateUser(r *Req[contract.IDParams, none, contract.UpdateUserRequest]) (out contract.AdminUserEnvelope, err error) {
	own := ""
	if r.Params.ID == r.User.ID && r.Principal.Session != nil {
		own = r.Principal.Session.ID
	}
	result, err := auth.UpdateUser(r.Ctx, r.Params.ID, r.Body, own)
	if err != nil {
		return out, err
	}
	if result.RoleChanged {
		if err := auth.LogEvent(r.DB, "role_changed", r.Params.ID, r.User.ID); err != nil {
			return out, err
		}
	}
	if result.PasswordReset {
		if err := auth.LogEvent(r.DB, "password_reset", r.Params.ID, r.User.ID); err != nil {
			return out, err
		}
	}
	return contract.AdminUserEnvelope{User: wireAdminUser(result.User)}, nil
}

func userDirectory(r *Req[none, none, none]) (out contract.Page[contract.DirectoryUser], err error) {
	out.Items, err = auth.Directory(r.Ctx)
	return out, err
}

func revokeUserTokens(r *Req[contract.IDParams, none, none]) (out contract.RevokeTokensResponse, err error) {
	err = r.Tx(func() error {
		if err := auth.RequireUser(r.DB, r.Params.ID); err != nil {
			return err
		}
		auth.DropSignInCodes(r.Params.ID)
		if out.Revoked, err = auth.RevokeUserTokens(r.DB, r.Params.ID, "", r.Now); err != nil || out.Revoked == 0 {
			return err
		}
		return auth.LogEvent(r.DB, "token_revoked", r.Params.ID, r.User.ID)
	})
	return out, err
}
