package push

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/json/v2"
	"math/big"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// devKey makes the secret the development one, which the recorded tests ran with.
func devKey(t *testing.T) {
	t.Setenv("NODE_ENV", "test")
	t.Setenv("HAUSWART_SECRET_KEY", "")
}

func TestCryptoAgainstTypeScript(t *testing.T) {
	devKey(t)
	golden.Replay(t, "testdata/crypto.json.gz", map[string]any{
		"vapidPublicKey": func() (string, error) {
			_, public, err := vapidKey()
			return public, err
		},
		"areUsableKeys": func(keys contract.PushDeviceRequestKeys) bool {
			return usableKeys(keys.P256dh, keys.Auth)
		},
	},
		// Random: TestEncryptionExample and TestAuthorization.
		"encryptPayload", "vapidAuthorization")
}

// recordedCaller is who subscribes, as TypeScript hands it to the service.
type recordedCaller struct {
	UserID    string `json:"userId"`
	SessionID string `json:"sessionId"`
	Origin    string `json:"origin"`
}

func signedIn(c *app.Ctx, userID, sessionID string) {
	c.User = &app.User{ID: userID}
	c.Principal = &app.Principal{Session: &app.SessionInfo{ID: sessionID}}
}

func TestDevicesAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/devices.json.gz", map[string]any{
		"addPushDevice": func(c *app.Ctx, who recordedCaller, in contract.PushDeviceRequest) (contract.PushDevice, error) {
			signedIn(c, who.UserID, who.SessionID)
			return Add(c, who.Origin, in)
		},
		"renewPushDevice": func(c *app.Ctx, who recordedCaller, id string, in contract.PushDeviceRequest) (contract.PushDevice, error) {
			signedIn(c, who.UserID, who.SessionID)
			return Renew(c, who.Origin, id, in)
		},
		"removePushDevice": func(c *app.Ctx, userID, id string) error {
			signedIn(c, userID, "")
			return Remove(c, id)
		},
		"listPushDevices": devicesOf,
		"getPushDevice":   deviceOf,
	})
}

// The example of RFC 8291, section 5: what is random is given.
func TestEncryptionExample(t *testing.T) {
	bytesOf := func(s string) []byte {
		out, err := decode(s)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	receiver, err := ecdh.P256().NewPublicKey(bytesOf(
		"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"))
	if err != nil {
		t.Fatal(err)
	}
	sender, err := ecdh.P256().NewPrivateKey(bytesOf("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := seal([]byte("When I grow up, I want to be a watermelon"), receiver, bytesOf("BTBZMqHH6r4Tts7J_aSIgg"), sender,
		bytesOf("DGv6ra1nlYgDCS1FRnbzlw"))
	if err != nil {
		t.Fatal(err)
	}
	want := "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl" +
		"7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
	if b64.EncodeToString(got) != want {
		t.Errorf("sealed to %s", b64.EncodeToString(got))
	}
}

func TestPayloadFillsOneRecordAtMost(t *testing.T) {
	keys := newBrowser(t).keys
	full, err := encrypt([]byte(strings.Repeat("x", maxPayloadBytes)), keys.P256dh, keys.Auth)
	if err != nil || len(full) != recordSize {
		t.Fatalf("%d bytes, %v", len(full), err)
	}
	if _, err := encrypt([]byte(strings.Repeat("x", maxPayloadBytes+1)), keys.P256dh, keys.Auth); err == nil {
		t.Error("too large a payload was taken")
	}
}

const hour = 60 * 60 * 1000

func TestAuthorization(t *testing.T) {
	devKey(t)
	const now = 1781481600000
	header := func(host string, after int64) string {
		h, err := authorization("https://"+host+".example.org/send/abc?x=1", "https://hauswart.example.org", now+after)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	first := header("push", 0)
	token, key, ok := strings.Cut(strings.TrimPrefix(first, "vapid t="), ", k=")
	parts := strings.Split(token, ".")
	if !ok || len(parts) != 3 {
		t.Fatal(first)
	}
	claims, err := decode(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"aud":"https://push.example.org","exp":1781524800,"sub":"https://hauswart.example.org"}`; string(claims) != want {
		t.Errorf("claims %s", claims)
	}
	_, public, err := vapidKey()
	if err != nil || key != public {
		t.Errorf("signed for %s, the key is %s (%v)", key, public, err)
	}
	point, err := decode(public)
	if err != nil {
		t.Fatal(err)
	}
	verifying, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), point)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := decode(parts[2])
	if err != nil || len(signature) != 64 {
		t.Fatalf("signature of %d bytes, %v", len(signature), err)
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if !ecdsa.Verify(verifying, sum[:], new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])) {
		t.Error("the signature does not fit")
	}
	if header("push", 5*hour) != first {
		t.Error("a token is used for hours")
	}
	if header("other", 0) == first || header("push", 7*hour) == first {
		t.Error("another service and an old token want a new one")
	}
}

// fakeBrowser is a browser's side of a subscription: its keys, and reading what was encrypted for them.
type fakeBrowser struct {
	key  *ecdh.PrivateKey
	auth []byte
	keys contract.PushDeviceRequestKeys
}

func (b fakeBrowser) read(t *testing.T, body []byte) (message pushMessage) {
	t.Helper()
	salt, end := body[:16], 21+int(body[20])
	sender, err := ecdh.P256().NewPublicKey(body[21:end])
	if err != nil {
		t.Fatal(err)
	}
	plain, err := open(b, sender, salt, body[end:])
	if err != nil {
		t.Fatal(err)
	}
	if plain[len(plain)-1] != 2 {
		t.Fatal("no end mark")
	}
	if err := json.Unmarshal(plain[:len(plain)-1], &message); err != nil {
		t.Fatal(err)
	}
	return message
}
