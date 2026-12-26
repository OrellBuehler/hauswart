// Package auth holds sign-in: users, passwords, sessions, API tokens and the limits on guessing.
package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime/debug"
	"strings"

	"golang.org/x/crypto/argon2"

	"github.com/orellbuehler/hauswart/internal/logs"
)

const (
	argonMemory  = 64 * 1024 // KiB
	argonTime    = 2
	argonThreads = 1
	argonKey     = 32
	argonSalt    = 32
)

// Every hash takes 64 MiB, so only so many run at once; the memory goes back to the system right after.
var hashing = make(chan struct{}, 2)

func argon(password string, salt []byte, time, memory uint32, threads uint8, size uint32) []byte {
	hashing <- struct{}{}
	defer func() {
		<-hashing
		debug.FreeOSMemory()
	}()
	return argon2.IDKey([]byte(password), salt, time, memory, threads, size)
}

// HashPassword is an argon2id hash in the PHC format.
func HashPassword(password string) string {
	salt := make([]byte, argonSalt)
	rand.Read(salt)
	sum := argon(password, salt, argonTime, argonMemory, argonThreads, argonKey)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(sum))
}

func verify(password, hash string) (bool, error) {
	malformed := errors.New("malformed password hash")
	parts := strings.Split(hash, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false, malformed
	}
	var version int
	var memory, time uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false, malformed
	}
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &time, &threads); err != nil || time == 0 || threads == 0 {
		return false, malformed
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(parts[4])
	sum, err2 := base64.RawStdEncoding.DecodeString(parts[5])
	if err1 != nil || err2 != nil || len(sum) == 0 {
		return false, malformed
	}
	return subtle.ConstantTimeCompare(argon(password, salt, time, memory, threads, uint32(len(sum))), sum) == 1, nil
}

// VerifyPassword says whether the password fits; a corrupt stored hash fits nothing.
func VerifyPassword(password, hash string) bool {
	ok, err := verify(password, hash)
	if err != nil {
		logs.Error("auth.malformed_password_hash", err)
	}
	return ok
}

// The hash of a password nobody has: checking an unknown name costs as much as a known one.
const dummyHash = "$argon2id$v=19$m=65536,t=2,p=1$" +
	"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
