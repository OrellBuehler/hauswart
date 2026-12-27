package auth

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json/v2"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

func TestTotpAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/totp.json.gz", map[string]any{
		"base32": func(in struct {
			Bytes []byte `json:"$bytes"`
		}) string {
			return base32Text.EncodeToString(in.Bytes)
		},
		"totpStep": totpStep,
		"totpCode": totpCode,
		"totpUri":  totpURI,
		"matchTotp": func(secret, code string, now int64) (*int64, error) {
			step, ok, err := matchTotp(secret, code, now)
			if !ok {
				return nil, err
			}
			return &step, err
		},
		// Random: the code under test is the alphabet, which base32 covers.
	}, "generateTotpSecret")
}

// replayable leaves out what a replay cannot repeat, since it depends on what the process remembers: spent rate limits,
// and passkey answers refused for their challenge. The API tests cover those.
func replayable(t *testing.T, file string) string {
	t.Helper()
	compressed, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		t.Fatal(err)
	}
	all, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	zw := gzip.NewWriter(&out)
	for line := range bytes.Lines(all) {
		if bytes.Contains(line, []byte(`"name":"RateLimitedError"`)) || bytes.Contains(line, []byte(`The passkey could not be verified.`)) ||
			bytes.Contains(line, []byte(`"fn":"verifyPasskey"`)) && bytes.Contains(line, []byte(`"out":null`)) {
			continue
		}
		if _, err := zw.Write(line); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "calls.json.gz")
	if err := os.WriteFile(path, out.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

type recordedConfirmation struct {
	UserID          string `json:"userId"`
	CurrentPassword string `json:"currentPassword"`
	ClientKey       string `json:"clientKey"`
}

type recordedParty struct {
	ID     string `json:"id"`
	Origin string `json:"origin"`
}

// remember makes the challenge of a recorded answer known, as if the options had been asked for here.
func remember(t *testing.T, clientData, userID string, now int64) {
	t.Helper()
	raw, err := base64.RawURLEncoding.DecodeString(clientData)
	if err != nil {
		t.Error(err)
	}
	var data struct {
		Challenge string `json:"challenge"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Error(err)
	}
	rememberChallenge(data.Challenge, userID, now)
}

func TestSecurityAgainstTypeScript(t *testing.T) {
	// The recorded secrets are encrypted with the development key.
	t.Setenv("NODE_ENV", "test")
	golden.ReplayDB(t, replayable(t, "testdata/security.json.gz"), map[string]any{
		"twoFactorStatus": func(c *app.Ctx, userID string) (contract.SecurityTwoFactor, error) {
			return TwoFactorStatus(c.DB, userID)
		},
		"twoFactorEnabled": func(c *app.Ctx, userID string) (bool, error) {
			on, err := confirmedTwoFactor(c.DB, userID)
			return on != nil, err
		},
		"startTwoFactor": func(c *app.Ctx, in recordedConfirmation) (contract.TwoFactorSetup, error) {
			ResetLimiters()
			return StartTwoFactor(c, in.UserID, in.CurrentPassword, in.ClientKey)
		},
		"enableTwoFactor": EnableTwoFactor,
		"disableTwoFactor": func(c *app.Ctx, in recordedConfirmation) error {
			ResetLimiters()
			return DisableTwoFactor(c, in.UserID, in.CurrentPassword, in.ClientKey)
		},
		"renewRecoveryCodes": func(c *app.Ctx, in recordedConfirmation) ([]string, error) {
			ResetLimiters()
			return RenewRecoveryCodes(c, in.UserID, in.CurrentPassword, in.ClientKey)
		},
		"requireSecondFactor": func(c *app.Ctx, user struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Locale   string `json:"locale"`
		}, code *string, address string) error {
			ResetLimiters()
			return requireSecondFactor(c, &row.User{ID: user.ID, Username: user.Username, Locale: user.Locale}, code, address)
		},
		"resetTwoFactorOf": ResetTwoFactorOf,
		"listPasskeys":     func(c *app.Ctx, userID string) ([]row.Passkey, error) { return ListPasskeys(c.DB, userID) },
		"removePasskey": func(c *app.Ctx, userID, id string) error {
			c.User = &app.User{ID: userID}
			return RemovePasskey(c, id)
		},
		"passkeyCreationOptions": func(c *app.Ctx, rp recordedParty, in recordedConfirmation) (map[string]any, error) {
			ResetLimiters()
			c.User = &app.User{ID: in.UserID}
			return PasskeyCreationOptions(c, RelyingParty(rp), in.CurrentPassword, in.ClientKey)
		},
		"passkeyRequestOptions": func(c *app.Ctx, rp recordedParty) map[string]any {
			return PasskeyRequestOptions(c, RelyingParty(rp))
		},
		"addPasskey": func(c *app.Ctx, rp recordedParty, userID, name string, credential contract.CreatePasskeyRequestCredential) (row.Passkey, error) {
			c.User = &app.User{ID: userID}
			remember(t, credential.Response.ClientDataJSON, userID, c.Now)
			return AddPasskey(c, RelyingParty(rp), name, credential)
		},
		"verifyPasskey": func(c *app.Ctx, rp recordedParty, credential contract.PasskeySignInRequestCredential) (*app.User, error) {
			remember(t, credential.Response.ClientDataJSON, "", c.Now)
			return VerifyPasskey(c, RelyingParty(rp), credential)
		},
		// Takes a URL object, which records as nothing; TestRelyingParty covers it.
	}, "relyingParty")
}

func TestRelyingParty(t *testing.T) {
	for origin, id := range map[string]string{
		"http://localhost":                    "localhost",
		"http://localhost:3000":               "localhost",
		"https://hauswart.example.org":        "hauswart.example.org",
		"https://hauswart.example.org:8443":   "hauswart.example.org",
		"https://[2001:db8::1]":               "[2001:db8::1]",
		"https://[2001:db8::1]:8443":          "[2001:db8::1]",
		"https://xn--hxajbheg2az3al.test:443": "xn--hxajbheg2az3al.test",
	} {
		if got := RelyingPartyAt(origin); got.ID != id || got.Origin != origin {
			t.Errorf("%s: %+v", origin, got)
		}
	}
}

func TestChallenges(t *testing.T) {
	const now = int64(1_800_000_000_000)
	take := func(what, value, user string, at int64, want bool) {
		t.Helper()
		if takeChallenge(value, user, at) != want {
			t.Errorf("%s: %v", what, !want)
		}
	}
	rememberChallenge("one", "ada", now)
	take("its owner", "one", "ada", now+challengeLifetimeMS-1, true)
	take("a used one", "one", "ada", now, false)
	rememberChallenge("two", "ada", now)
	take("another person", "two", "ben", now, false)
	take("used up by that", "two", "ada", now, false)
	rememberChallenge("three", "", now)
	take("a late one", "three", "", now+challengeLifetimeMS, false)
	take("an unknown one", "four", "", now, false)

	challenges.open, challenges.order = map[string]openChallenge{}, nil
	for i := range maxOpenChallenges + 5 {
		rememberChallenge(string(rune(i+0x100)), "", now)
	}
	if n := len(challenges.open); n != maxOpenChallenges || len(challenges.order) != n {
		t.Errorf("%d open, %d queued", n, len(challenges.order))
	}
	take("the oldest made room", string(rune(0x100)), "", now, false)
	rememberChallenge("late", "", now+challengeLifetimeMS)
	if len(challenges.open) != 1 {
		t.Errorf("%d left after they ran out", len(challenges.open))
	}
}
