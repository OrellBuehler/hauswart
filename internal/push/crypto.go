package push

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json/v2"
	"errors"
	"math/big"
	"slices"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const (
	recordSize = 4096
	// What fits into the one record a push service accepts: the record less its header (86), tag (16) and end mark (1).
	maxPayloadBytes = recordSize - 86 - 16 - 1

	jwtLifetimeS = 12 * 60 * 60
	// Push services want a token used for at least an hour; it is made anew when this much of it is left.
	jwtRenewBeforeS = 6 * 60 * 60
)

var b64 = base64.RawURLEncoding

// decode reads base64url with or without padding.
func decode(s string) ([]byte, error) { return b64.DecodeString(strings.TrimRight(s, "=")) }

// vapidKey is the key pair this server identifies itself with to push services (VAPID, RFC 8292), derived from
// HAUSWART_SECRET_KEY: there is nothing to configure or store, and another secret key makes another pair (browsers then
// subscribe again). public is what a browser needs to subscribe (`applicationServerKey`). The derivation must not
// change, or every subscription of an installation is lost.
func vapidKey() (key *ecdsa.PrivateKey, public string, err error) {
	signed, err := secrets.Sign("web-push", "vapid")
	if err != nil {
		return nil, "", err
	}
	seed, err := decode(signed)
	if err != nil {
		return nil, "", err
	}
	// A private key of P-256 is a number from 1 to its order minus 1.
	scalar := new(big.Int).SetBytes(seed)
	scalar.Mod(scalar, new(big.Int).Sub(elliptic.P256().Params().N, big.NewInt(1)))
	scalar.Add(scalar, big.NewInt(1))
	if key, err = ecdsa.ParseRawPrivateKey(elliptic.P256(), scalar.FillBytes(make([]byte, 32))); err != nil {
		return nil, "", err
	}
	point, err := key.PublicKey.Bytes()
	return key, b64.EncodeToString(point), err
}

// signToken makes a signed token (JWT, ES256), what push services know a sender by.
func signToken(header string, claims any, key *ecdsa.PrivateKey) (string, error) {
	body, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	unsigned := b64.EncodeToString([]byte(header)) + "." + b64.EncodeToString(body)
	sum := sha256.Sum256([]byte(unsigned))
	r, s, err := ecdsa.Sign(rand.Reader, key, sum[:])
	if err != nil {
		return "", err
	}
	// JWT wants the two numbers side by side, not ASN.1.
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return unsigned + "." + b64.EncodeToString(signature), nil
}

type vapidToken struct {
	header    string
	expiresAt int64
}

// One token per key, push service and sender: Apple refuses one that is made anew all the time.
var tokens = struct {
	sync.Mutex
	m map[string]vapidToken
}{m: map[string]vapidToken{}}

// authorization is the `Authorization` header for the push service at endpoint; subject is an address that says who
// sends.
func authorization(endpoint, subject string, now int64) (string, error) {
	u, ok := netguard.ParseURL(endpoint)
	if !ok {
		return "", errors.New("the push endpoint is not a web address")
	}
	audience := u.Scheme + "://" + u.Host
	key, public, err := vapidKey()
	if err != nil {
		return "", err
	}
	cacheKey := public + " " + audience + " " + subject
	seconds := now / 1000
	tokens.Lock()
	defer tokens.Unlock()
	if t, ok := tokens.m[cacheKey]; ok && t.expiresAt-seconds > jwtRenewBeforeS && t.expiresAt-seconds <= jwtLifetimeS {
		return t.header, nil
	}
	expiresAt := seconds + jwtLifetimeS
	token, err := signToken(`{"typ":"JWT","alg":"ES256"}`, struct {
		Aud string `json:"aud"`
		Exp int64  `json:"exp"`
		Sub string `json:"sub"`
	}{audience, expiresAt, subject}, key)
	if err != nil {
		return "", err
	}
	header := "vapid t=" + token + ", k=" + public
	tokens.m[cacheKey] = vapidToken{header, expiresAt}
	return header, nil
}

// encrypt seals a payload for one browser (aes128gcm, RFC 8291): the push service passes it on and cannot read it.
func encrypt(payload []byte, p256dh, auth string) ([]byte, error) {
	if len(payload) > maxPayloadBytes {
		return nil, errors.New("the push payload is too large")
	}
	point, err := decode(p256dh)
	if err != nil {
		return nil, err
	}
	secret, err := decode(auth)
	if err != nil {
		return nil, err
	}
	receiver, err := ecdh.P256().NewPublicKey(point)
	if err != nil {
		return nil, err
	}
	sender, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	return seal(payload, receiver, secret, sender, salt)
}

// seal is encrypt with what is random given.
func seal(payload []byte, receiver *ecdh.PublicKey, auth []byte, sender *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	shared, err := sender.ECDH(receiver)
	if err != nil {
		return nil, err
	}
	public := sender.PublicKey().Bytes()
	secret, err := hkdf.Key(sha256.New, shared, auth, "WebPush: info\x00"+string(receiver.Bytes())+string(public), 32)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, secret, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, secret, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	out := binary.BigEndian.AppendUint32(slices.Clone(salt), recordSize)
	out = append(append(out, byte(len(public))), public...)
	// 2 is the end mark of the last record.
	return gcm.Seal(out, nonce, append(slices.Clone(payload), 2), nil), nil
}

// usableKeys says whether a browser's keys can be encrypted for: an uncompressed point on P-256 and a 16 byte secret.
func usableKeys(p256dh, auth string) bool {
	if secret, err := decode(auth); err != nil || len(secret) != 16 {
		return false
	}
	_, err := encrypt(nil, p256dh, auth)
	return err == nil
}
