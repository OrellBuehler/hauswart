package core

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const (
	// GuestCookie remembers a correct PIN.
	GuestCookie      = "hauswart_guest"
	guestCookieTTLMS = 12 * 60 * 60 * 1000
	guestPINPurpose  = "guest-pin"
)

var guestPIN = regexp.MustCompile(`^[0-9]{4,8}$`)

// GuestState is what a token opens.
type GuestState int

const (
	// GuestUnknown is no link at all: a guess, or a link long deleted.
	GuestUnknown GuestState = iota
	// GuestGone is revoked, expired, not yet valid or closed by too many wrong PINs; callers show the same page as
	// for an unknown token, so nobody learns which it was.
	GuestGone
	// GuestLocked is waiting for the PIN.
	GuestLocked
	GuestOpen
)

// guestCookieMessage is what the signature covers: link, a fingerprint of the PIN hash and the expiry, so that a new
// PIN (or none) ends every unlock.
func guestCookieMessage(l row.GuestLink, expires int64) string {
	return l.ID + "|" + secrets.Hash(or(l.PINHash, ""))[:16] + "|" + strconv.FormatInt(expires, 10)
}

// guestPINCookie is the value of the cookie and the instant it ends.
func guestPINCookie(c *app.Ctx, l row.GuestLink) (value string, expires int64, err error) {
	expires = min(c.Now+guestCookieTTLMS, int64(l.ExpiresAt))
	signature, err := secrets.Sign(guestPINPurpose, guestCookieMessage(l, expires))
	return strconv.FormatInt(expires, 10) + "." + signature, expires, err
}

func hasPINAccess(c *app.Ctx, l row.GuestLink, cookie string) bool {
	number, signature, found := strings.Cut(cookie, ".")
	expires, err := strconv.ParseInt(number, 10, 64)
	return found && err == nil && expires > c.Now &&
		secrets.Verify(guestPINPurpose, guestCookieMessage(l, expires), signature)
}

// GuestAccess is what a token and the guest cookie open. The link is there when it is locked or open.
func GuestAccess(c *app.Ctx, token, cookie string) (*row.GuestLink, GuestState, error) {
	l, err := findGuestLink(c, token)
	switch {
	case err != nil || l == nil:
		return nil, GuestUnknown, err
	case guestLinkStatus(*l, c.Now) != contract.GuestLinkStatusActive:
		return nil, GuestGone, nil
	case l.PINHash == nil:
		return l, GuestOpen, nil
	case l.PINFailures >= maxPINFailures:
		return nil, GuestGone, nil
	case hasPINAccess(c, *l, cookie):
		return l, GuestOpen, nil
	}
	return l, GuestLocked, nil
}

// GuestUnlock is the cookie a correct PIN earns.
type GuestUnlock struct {
	Value   string
	Expires int64
}

// AttemptGuestPIN is one guess; nil without an error says the PIN was wrong, and a rate limit is the error. The attempt
// is reserved before the (slow) hash check, so parallel guesses cannot slip past the limits; a correct PIN gives it
// back. Wrong guesses also count against the link's lifetime budget.
func AttemptGuestPIN(c *app.Ctx, l row.GuestLink, pin, address string) (*GuestUnlock, error) {
	release, err := auth.GuestPINLimiter.Acquire(l.ID, address)
	if err != nil {
		return nil, err
	}
	if l.PINHash == nil || !guestPIN.MatchString(pin) || !auth.VerifyPassword(pin, *l.PINHash) {
		return nil, addPINFailure(c, l.ID)
	}
	release()
	if err := clearPINFailures(c, l); err != nil {
		return nil, err
	}
	value, expires, err := guestPINCookie(c, l)
	return &GuestUnlock{value, expires}, err
}
