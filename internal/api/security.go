package api

import (
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/row"
)

func init() {
	bind(contract.OpMeSecurity, security)
	bind(contract.OpTwoFactorSetup, setupTwoFactor)
	bind(contract.OpTwoFactorEnable, enableTwoFactor)
	bind(contract.OpTwoFactorDisable, disableTwoFactor)
	bind(contract.OpTwoFactorRecoveryCodes, renewRecoveryCodes)
	bind(contract.OpPasskeysOptions, passkeyOptions)
	bind(contract.OpPasskeysCreate, createPasskey)
	remove(contract.OpPasskeysDelete, auth.RemovePasskey)
}

func wirePasskey(p row.Passkey) contract.Passkey {
	return contract.Passkey{ID: p.ID, Name: p.Name, BackedUp: p.BackedUp, LastUsedAt: p.LastUsedAt, CreatedAt: p.CreatedAt}
}

func security(r *Req[none, none, none]) (out contract.Security, err error) {
	if out.TwoFactor, err = auth.TwoFactorStatus(r.DB, r.User.ID); err != nil {
		return out, err
	}
	passkeys, err := auth.ListPasskeys(r.DB, r.User.ID)
	out.Passkeys = contract.PageOf(passkeys, wirePasskey).Items
	return out, err
}

func setupTwoFactor(r *Req[none, none, contract.ConfirmPasswordRequest]) (contract.TwoFactorSetup, error) {
	return auth.StartTwoFactor(r.Ctx, r.User.ID, r.Body.CurrentPassword, r.Call.Address())
}

func enableTwoFactor(r *Req[none, none, contract.EnableTwoFactorRequest]) (out contract.RecoveryCodes, err error) {
	out.RecoveryCodes, err = auth.EnableTwoFactor(r.Ctx, r.User.ID, r.Body.Code)
	return out, err
}

func disableTwoFactor(r *Req[none, none, contract.ConfirmPasswordRequest]) (none, error) {
	return none{}, auth.DisableTwoFactor(r.Ctx, r.User.ID, r.Body.CurrentPassword, r.Call.Address())
}

func renewRecoveryCodes(r *Req[none, none, contract.ConfirmPasswordRequest]) (out contract.RecoveryCodes, err error) {
	out.RecoveryCodes, err = auth.RenewRecoveryCodes(r.Ctx, r.User.ID, r.Body.CurrentPassword, r.Call.Address())
	return out, err
}

func passkeyOptions(r *Req[none, none, contract.ConfirmPasswordRequest]) (out contract.PasskeyCreationOptions, err error) {
	out.Options, err = auth.PasskeyCreationOptions(r.Ctx, relyingParty(r.Call), r.Body.CurrentPassword, r.Call.Address())
	return out, err
}

func createPasskey(r *Req[none, none, contract.CreatePasskeyRequest]) (contract.Passkey, error) {
	passkey, err := auth.AddPasskey(r.Ctx, relyingParty(r.Call), r.Body.Name, r.Body.Credential)
	return wirePasskey(passkey), err
}
