// Package secrets encrypts what is stored encrypted and signs what leaves the server, with HAUSWART_SECRET_KEY.
package secrets

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"
	"regexp"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/logs"
)

const (
	version  = "v1"
	ivBytes  = 12
	tagBytes = 16
	keyBytes = 32
	help     = "HAUSWART_SECRET_KEY must be 32 random bytes encoded as base64. Generate one with: openssl rand -base64 32"
)

var (
	// Publicly known, used only in development so that it works without configuration.
	insecureDevKey = bytes.Repeat([]byte("hauswart-insecure-dev-key"), 2)[:keyBytes]
	base64RE       = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)
	warnOnce       sync.Once
)

func key() ([]byte, error) {
	raw := strings.TrimSpace(os.Getenv("HAUSWART_SECRET_KEY"))
	if raw == "" {
		if !config.Development() {
			return nil, errors.New("HAUSWART_SECRET_KEY is not set. " + help)
		}
		warnOnce.Do(func() { logs.Warn("secrets.insecure_development_key") })
		return insecureDevKey, nil
	}
	if base64RE.MatchString(raw) {
		k, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(raw, "="))
		if err == nil && len(k) == keyBytes {
			return k, nil
		}
	}
	return nil, errors.New("HAUSWART_SECRET_KEY is invalid. " + help)
}

// Check fails when the key is missing or malformed; the server calls it once at the start.
func Check() error {
	_, err := key()
	return err
}

func aead() (cipher.AEAD, error) {
	k, err := key()
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Encrypt returns `v1.<iv>.<ciphertext and tag>`; the version is authenticated too.
func Encrypt(plaintext string) (string, error) {
	gcm, err := aead()
	if err != nil {
		return "", err
	}
	iv := make([]byte, ivBytes)
	rand.Read(iv)
	body := gcm.Seal(nil, iv, []byte(plaintext), []byte(version))
	return version + "." + base64.RawURLEncoding.EncodeToString(iv) + "." + base64.RawURLEncoding.EncodeToString(body), nil
}

func Decrypt(payload string) (string, error) {
	malformed := errors.New("cannot decrypt secret: unsupported or malformed format")
	parts := strings.Split(payload, ".")
	if len(parts) != 3 || parts[0] != version {
		return "", malformed
	}
	iv, err1 := base64.RawURLEncoding.DecodeString(parts[1])
	body, err2 := base64.RawURLEncoding.DecodeString(parts[2])
	if err1 != nil || err2 != nil || len(iv) != ivBytes || len(body) < tagBytes {
		return "", malformed
	}
	gcm, err := aead()
	if err != nil {
		return "", err
	}
	out, err := gcm.Open(nil, iv, body, []byte(version))
	if err != nil {
		return "", errors.New("cannot decrypt secret: data was tampered with or HAUSWART_SECRET_KEY is wrong")
	}
	return string(out), nil
}

func mac(purpose, message string) ([]byte, error) {
	k, err := key()
	if err != nil {
		return nil, err
	}
	inner := hmac.New(sha256.New, k)
	inner.Write([]byte("purpose:" + purpose))
	outer := hmac.New(sha256.New, inner.Sum(nil))
	outer.Write([]byte(message))
	return outer.Sum(nil), nil
}

// Sign is the HMAC-SHA256 (base64url) of a message, keyed per purpose.
func Sign(purpose, message string) (string, error) {
	sum, err := mac(purpose, message)
	return base64.RawURLEncoding.EncodeToString(sum), err
}

// Verify checks a signature of Sign in constant time.
func Verify(purpose, message, signature string) bool {
	given, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil {
		return false
	}
	expected, err := mac(purpose, message)
	return err == nil && subtle.ConstantTimeCompare(given, expected) == 1
}

// Hash is the SHA-256 of a text in hex.
func Hash(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// Token is 32 random bytes as base64url.
func Token() string { return Random(32) }

// Random is n random bytes as base64url.
func Random(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}
