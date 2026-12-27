// Package config reads the settings of the server from the environment.
package config

import (
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/orellbuehler/hauswart/internal/dates"
)

const defaultTimeZone = "Europe/Zurich"

// Version is the version of the app, set by the build.
var Version = "dev"

func env(name string) string { return strings.TrimSpace(os.Getenv(name)) }

// Development is on when NODE_ENV says development or test: it allows running without a secret key.
func Development() bool {
	mode := env("NODE_ENV")
	return mode == "development" || mode == "test"
}

type zone struct {
	name string
	loc  *time.Location
}

var checked atomic.Pointer[zone]

func loadZone() (*zone, error) {
	name := env("HAUSWART_TZ")
	if name == "" {
		name = defaultTimeZone
	}
	if z := checked.Load(); z != nil && z.name == name {
		return z, nil
	}
	loc, err := dates.Zone(name)
	if err != nil {
		return nil, fmt.Errorf("HAUSWART_TZ is not a valid IANA time zone; use a name like %s", defaultTimeZone)
	}
	z := &zone{name, loc}
	checked.Store(z)
	return z, nil
}

// CheckTimeZone fails for a HAUSWART_TZ that is no time zone; the server calls it once at the start.
func CheckTimeZone() error {
	_, err := loadZone()
	return err
}

// TimeZone is the household time zone (HAUSWART_TZ).
func TimeZone() string {
	z, err := loadZone()
	if err != nil {
		panic(err)
	}
	return z.name
}

// Today is the date in the household time zone at an instant.
func Today(ms int64) string { return dates.LocalDate(TimeZone(), ms) }

// SetupToken is the optional first-run setup token (HAUSWART_SETUP_TOKEN), "" when there is none.
func SetupToken() string { return env("HAUSWART_SETUP_TOKEN") }

// TwoFactorResetUsername is whose two-step sign-in is turned off at start (HAUSWART_TWO_FACTOR_RESET), "" for nobody's.
func TwoFactorResetUsername() string { return env("HAUSWART_TWO_FACTOR_RESET") }

// InsecureCookies: HAUSWART_COOKIE_SECURE=false, for plain HTTP.
func InsecureCookies() bool { return os.Getenv("HAUSWART_COOKIE_SECURE") == "false" }

// DatabasePath is DATABASE_PATH.
func DatabasePath() string {
	if p := os.Getenv("DATABASE_PATH"); p != "" {
		return p
	}
	return "./data/hauswart.db"
}
