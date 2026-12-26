package auth

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"strings"
	"sync"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/protocol/webauthncose"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

// Passkeys are discoverable and need user verification, so one passkey is a complete sign-in. The answers of the browser
// are taken as @simplewebauthn/server takes them in the TypeScript server, and stored the same: either server can sign in
// with a passkey the other one added.

const (
	challengeLifetimeMS = 5 * minuteMS
	maxOpenChallenges   = 10_000
	maxPasskeys         = 20
)

// EdDSA, ES256, RS256: fixed, so a key never depends on what the runtime of the day can verify.
var passkeyAlgorithms = []protocol.CredentialParameter{
	{Type: protocol.PublicKeyCredentialType, Algorithm: webauthncose.AlgEdDSA},
	{Type: protocol.PublicKeyCredentialType, Algorithm: webauthncose.AlgES256},
	{Type: protocol.PublicKeyCredentialType, Algorithm: webauthncose.AlgRS256},
}

type openChallenge struct {
	// userID is whose passkey is being added; "" for a sign-in, where nobody is known yet.
	userID    string
	expiresAt int64
}

// The challenges handed to a browser and not answered yet. In memory on purpose: they live for minutes, and a restart
// only means trying again.
var challenges = struct {
	sync.Mutex
	open map[string]openChallenge
	// order is oldest first, and all live equally long.
	order []string
}{open: map[string]openChallenge{}}

func rememberChallenge(value, userID string, now int64) {
	challenges.Lock()
	defer challenges.Unlock()
	for len(challenges.order) > 0 {
		oldest := challenges.order[0]
		if c, ok := challenges.open[oldest]; ok && c.expiresAt > now && len(challenges.open) < maxOpenChallenges {
			break
		}
		delete(challenges.open, oldest)
		challenges.order = challenges.order[1:]
	}
	challenges.open[value] = openChallenge{userID, now + challengeLifetimeMS}
	challenges.order = append(challenges.order, value)
}

// takeChallenge uses a challenge up: false when it is unknown, used, over or was made for something else.
func takeChallenge(value, userID string, now int64) bool {
	challenges.Lock()
	defer challenges.Unlock()
	c, ok := challenges.open[value]
	delete(challenges.open, value)
	return ok && c.userID == userID && c.expiresAt > now
}

// RelyingParty is the site a passkey belongs to: the address the app is opened at.
type RelyingParty struct{ ID, Origin string }

// RelyingPartyAt is the relying party of an origin such as https://hauswart.example.org:8443.
func RelyingPartyAt(origin string) RelyingParty {
	_, host, _ := strings.Cut(origin, "://")
	if i := strings.LastIndexByte(host, ':'); i >= 0 && !strings.HasSuffix(host, "]") {
		host = host[:i]
	}
	return RelyingParty{ID: host, Origin: origin}
}

func ListPasskeys(s *db.Session, userID string) ([]row.Passkey, error) {
	return db.List[row.Passkey](s, "WHERE user_id = ? ORDER BY created_at, id", userID)
}

// PasskeyCreationOptions is what `navigator.credentials.create` gets for the caller.
func PasskeyCreationOptions(c *app.Ctx, rp RelyingParty, password, address string) (map[string]any, error) {
	user, err := confirmPassword(c, c.User.ID, password, address)
	if err != nil {
		return nil, err
	}
	existing, err := db.List[row.Passkey](c.DB, "WHERE user_id = ? ORDER BY rowid", user.ID)
	if err != nil {
		return nil, err
	}
	excluded := make([]map[string]any, len(existing))
	for i, p := range existing {
		excluded[i] = map[string]any{"id": p.CredentialID, "transports": p.Transports, "type": "public-key"}
	}
	name := user.Username
	if user.DisplayName != nil {
		name = *user.DisplayName
	}
	value := secrets.Token()
	rememberChallenge(value, user.ID, c.Now)
	return map[string]any{
		"challenge":          value,
		"rp":                 map[string]any{"name": "hauswart", "id": rp.ID},
		"user":               map[string]any{"id": base64.RawURLEncoding.EncodeToString([]byte(user.ID)), "name": user.Username, "displayName": name},
		"pubKeyCredParams":   passkeyAlgorithms,
		"timeout":            challengeLifetimeMS,
		"attestation":        "none",
		"excludeCredentials": excluded,
		// A passkey replaces the name and the password, so the device must know both who it is for and that its owner is
		// there (fingerprint, face, PIN).
		"authenticatorSelection": map[string]any{"residentKey": "required", "userVerification": "required", "requireResidentKey": true},
		"extensions":             map[string]any{"credProps": true},
		"hints":                  []string{},
	}, nil
}

// PasskeyRequestOptions names no passkeys: the browser offers those it has for this site, and the server gives nothing
// away.
func PasskeyRequestOptions(c *app.Ctx, rp RelyingParty) map[string]any {
	value := secrets.Token()
	rememberChallenge(value, "", c.Now)
	return map[string]any{"rpId": rp.ID, "challenge": value, "timeout": challengeLifetimeMS, "userVerification": "required"}
}

var errRefused = errors.New("passkey refused")

// answers says whether client data is for this ceremony at this site, and uses its challenge up. The library compares the
// origin more loosely.
func answers(data protocol.CollectedClientData, ceremony protocol.CeremonyType, rp RelyingParty, userID string, now int64) bool {
	return data.Type == ceremony && takeChallenge(data.Challenge, userID, now) && data.Origin == rp.Origin
}

// backupFlags refuses a key that says it is backed up but cannot be.
func backupFlags(flags protocol.AuthenticatorFlags) error {
	if flags.HasBackupState() && !flags.HasBackupEligible() {
		return errRefused
	}
	return nil
}

// registered is the authenticator data of a new passkey.
func registered(rp RelyingParty, userID string, credential contract.CreatePasskeyRequestCredential, now int64) (protocol.AuthenticatorData, error) {
	var none protocol.AuthenticatorData
	body, err := json.Marshal(credential)
	if err != nil || credential.ID != credential.RawID {
		return none, errors.Join(errRefused, err)
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(body)
	if err != nil {
		return none, err
	}
	data := parsed.Response.CollectedClientData
	if !answers(data, protocol.CreateCeremony, rp, userID, now) {
		return none, errRefused
	}
	err = data.Verify(data.Challenge, protocol.CreateCeremony, []string{rp.Origin}, nil, nil, protocol.TopOriginExplicitVerificationMode, true)
	if err != nil {
		return none, err
	}
	object := &parsed.Response.AttestationObject
	hash := sha256.Sum256(parsed.Raw.AttestationResponse.ClientDataJSON)
	err = object.Verify(rp.ID, hash[:], true, true, nil, passkeyAlgorithms, protocol.AttestationPolicy{}, protocol.SignaturePolicy{})
	if err != nil {
		return none, err
	}
	return object.AuthData, backupFlags(object.AuthData.Flags)
}

// asserted is the authenticator data of a sign-in that the stored key has signed.
func asserted(rp RelyingParty, credential contract.PasskeySignInRequestCredential, publicKey string, now int64) (protocol.AuthenticatorData, error) {
	var none protocol.AuthenticatorData
	body, err := json.Marshal(credential)
	if err != nil || credential.ID != credential.RawID {
		return none, errors.Join(errRefused, err)
	}
	key, err := base64.RawURLEncoding.DecodeString(publicKey)
	if err != nil {
		return none, err
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(body)
	if err != nil {
		return none, err
	}
	data := parsed.Response.CollectedClientData
	if !answers(data, protocol.AssertCeremony, rp, "", now) {
		return none, errRefused
	}
	err = parsed.Verify(data.Challenge, rp.ID, "", []string{rp.Origin}, nil, nil, protocol.TopOriginExplicitVerificationMode, true,
		true, true, key, protocol.SignaturePolicy{})
	if err != nil {
		return none, err
	}
	return parsed.Response.AuthenticatorData, backupFlags(parsed.Response.AuthenticatorData.Flags)
}

// refused logs why an answer of a browser was refused, by the kind of error only: the texts quote what the browser sent.
func refused(err error) { logs.Info("auth.passkey_refused", "name", logs.Kind(err)) }

// AddPasskey stores the key of the browser's answer for the caller.
func AddPasskey(c *app.Ctx, rp RelyingParty, name string, credential contract.CreatePasskeyRequestCredential) (record row.Passkey, err error) {
	data, err := registered(rp, c.User.ID, credential, c.Now)
	if err != nil {
		refused(err)
		return record, app.InvalidField("credential", "The passkey could not be verified.")
	}
	transports := credential.Response.Transports
	if transports == nil {
		transports = []string{}
	}
	err = c.Tx(func() error {
		n, err := db.Count[row.Passkey](c.DB, "WHERE user_id = ?", c.User.ID)
		if err != nil {
			return err
		}
		if n >= maxPasskeys {
			return app.Conflict("At most 20 passkeys per person")
		}
		record, err = db.Insert[row.Passkey](c.DB, db.Set{
			"user_id": c.User.ID, "name": name,
			"credential_id": base64.RawURLEncoding.EncodeToString(data.AttData.CredentialID),
			"public_key":    base64.RawURLEncoding.EncodeToString(data.AttData.CredentialPublicKey),
			"counter":       int64(data.Counter), "transports": transports, "backed_up": data.Flags.HasBackupState(),
		})
		return err
	})
	if db.IsUnique(err) {
		return record, app.Conflict("This passkey is already added")
	}
	if err != nil {
		return record, err
	}
	return record, LogEvent(c.DB, "passkey_added", c.User.ID, c.User.ID)
}

func RemovePasskey(c *app.Ctx, id string) error {
	n, err := db.Delete[row.Passkey](c.DB, "WHERE id = ? AND user_id = ?", id, c.User.ID)
	if err != nil {
		return err
	}
	if n == 0 {
		return app.NotFound("Passkey")
	}
	return LogEvent(c.DB, "passkey_removed", c.User.ID, c.User.ID)
}

// VerifyPasskey is who signs in with this passkey, nil when it is unknown or its signature does not hold. No second step
// follows: the device is one factor, unlocking it the other.
func VerifyPasskey(c *app.Ctx, rp RelyingParty, credential contract.PasskeySignInRequestCredential) (*app.User, error) {
	passkey, err := db.Find[row.Passkey](c.DB, "WHERE credential_id = ?", credential.ID)
	if err != nil {
		return nil, err
	}
	if passkey == nil {
		logAttempt("login_failed", nil)
		return nil, nil
	}
	user, err := db.Get[row.User](c.DB, passkey.UserID)
	if err != nil || user == nil {
		return nil, err
	}
	data, err := asserted(rp, credential, passkey.PublicKey, c.Now)
	// A counter that did not grow is a copy of the key at work; synced passkeys always say 0.
	if err == nil && (data.Counter > 0 || passkey.Counter > 0) && int64(data.Counter) <= passkey.Counter {
		err = errRefused
	}
	if err != nil {
		refused(err)
		logAttempt("login_failed", &user.ID)
		return nil, nil
	}
	_, err = db.Update[row.Passkey](c.DB, db.Set{"counter": int64(data.Counter), "backed_up": data.Flags.HasBackupState(),
		"last_used_at": c.Instant()}, "WHERE id = ?", passkey.ID)
	if err != nil {
		return nil, err
	}
	logAttempt("login_succeeded", &user.ID)
	caller := Caller(*user)
	return &caller, nil
}
