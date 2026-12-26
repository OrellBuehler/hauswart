package auth

import (
	"strings"
	"testing"
)

func TestPasswords(t *testing.T) {
	const password = "correct-horse-battery"
	// Hashed by the TypeScript server.
	const old = "$argon2id$v=19$m=8,t=1,p=1$9lD9HrVAvNofvC4EKaGPsRWQrkMUapMDvg3grYxl+5c$PTYe+qbkCstGCSSsU2i9LL2NjiazoCgiSBBE8ESLmuk"
	made := HashPassword(password)
	if !strings.HasPrefix(made, "$argon2id$v=19$m=65536,t=2,p=1$") {
		t.Errorf("format: %s", made)
	}
	for _, hash := range []string{old, made} {
		if !VerifyPassword(password, hash) || VerifyPassword("wrong", hash) {
			t.Errorf("%s", hash)
		}
	}
	for _, hash := range []string{"", "x", "$argon2id$v=19$m=8,t=0,p=1$AAAA$AAAA", "$2b$10$abc"} {
		if VerifyPassword(password, hash) {
			t.Errorf("%q fits", hash)
		}
	}
	// An unknown name must cost as much as a known one: the stand-in is a hash that really gets computed.
	if ok, err := verify(password, dummyHash); ok || err != nil {
		t.Errorf("dummy: %v %v", ok, err)
	}
}
