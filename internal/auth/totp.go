package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
)

// Codes of the authenticator app: RFC 6238 with what every app defaults to (SHA-1, 6 digits, 30 seconds).

const (
	totpStepMS      = 30_000
	totpSecretBytes = 20
)

var base32Text = base32.StdEncoding.WithPadding(base32.NoPadding)

func randomBase32(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base32Text.EncodeToString(b)
}

func totpStep(ms int64) int64 { return ms / totpStepMS }

func totpCode(secret string, step int64) (string, error) {
	key, err := base32Text.DecodeString(secret)
	if err != nil {
		return "", fmt.Errorf("not a base32 secret: %w", err)
	}
	mac := hmac.New(sha1.New, key)
	mac.Write(binary.BigEndian.AppendUint64(nil, uint64(step)))
	sum := mac.Sum(nil)
	number := binary.BigEndian.Uint32(sum[sum[len(sum)-1]&15:]) & 0x7fffffff
	return fmt.Sprintf("%06d", number%1_000_000), nil
}

// matchTotp is the step a six-digit code belongs to; ok is false when it fits none around now. One step to either side is
// taken, for a clock that is a little off.
func matchTotp(secret, code string, now int64) (step int64, ok bool, err error) {
	current := totpStep(now)
	for step := current - 1; step <= current+1; step++ {
		expected, err := totpCode(secret, step)
		if err != nil {
			return 0, false, err
		}
		if subtle.ConstantTimeCompare([]byte(code), []byte(expected)) == 1 {
			return step, true, nil
		}
	}
	return 0, false, nil
}

// totpURI is what the QR code for the authenticator app holds.
func totpURI(secret, username string) string {
	return "otpauth://totp/hauswart:" + url.PathEscape(username) + "?secret=" + secret +
		"&issuer=hauswart&algorithm=SHA1&digits=6&period=30"
}
