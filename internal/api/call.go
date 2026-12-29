package api

import (
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
)

const (
	localeCookie       = "PARAGLIDE_LOCALE"
	localeCookieMaxAge = 34_560_000
)

// Call is a request with what the server worked out about it before any route sees it.
type Call struct {
	W http.ResponseWriter
	R *http.Request
	// Principal is nil for an anonymous caller.
	Principal *app.Principal
	settings  *Settings
	// assistant: the request is a tool of the MCP server at work.
	assistant bool
}

// Settings say how the server is reached: from the environment, as the reverse proxy needs it.
type Settings struct {
	// Origin is the public origin (ORIGIN), "" when it is taken from the request.
	Origin                                    string
	addressHeader, protocolHeader, hostHeader string
	xffDepth                                  int
}

// ReadSettings reads ORIGIN, ADDRESS_HEADER, XFF_DEPTH, PROTOCOL_HEADER and HOST_HEADER.
func ReadSettings() (*Settings, error) {
	s := &Settings{
		addressHeader:  os.Getenv("ADDRESS_HEADER"),
		protocolHeader: os.Getenv("PROTOCOL_HEADER"),
		hostHeader:     os.Getenv("HOST_HEADER"),
		xffDepth:       1,
	}
	if raw := os.Getenv("XFF_DEPTH"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			return nil, fmt.Errorf("XFF_DEPTH must be a number from 1, not %q", raw)
		}
		s.xffDepth = n
	}
	if raw := strings.TrimSpace(os.Getenv("ORIGIN")); raw != "" {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Host == "" || u.Path != "" && u.Path != "/" ||
			u.RawQuery != "" || u.Fragment != "" || u.User != nil {
			return nil, fmt.Errorf("ORIGIN must be an origin such as https://hauswart.example.org, not %s", raw)
		}
		host, ok := contract.CanonicalHost(strings.TrimSuffix(u.Host, ":"+u.Port()))
		if !ok {
			return nil, fmt.Errorf("ORIGIN must be an origin such as https://hauswart.example.org, not %s", raw)
		}
		if u.Port() != "" {
			host += ":" + u.Port()
		}
		s.Origin = origin(u.Scheme, host)
	}
	return s, nil
}

func origin(scheme, host string) string {
	host = strings.ToLower(host)
	if scheme == "http" {
		host = strings.TrimSuffix(host, ":80")
	} else if scheme == "https" {
		host = strings.TrimSuffix(host, ":443")
	}
	return scheme + "://" + host
}

// Origin is the origin of the app as this request reached it.
func (c *Call) Origin() string { return c.settings.OriginOf(c.R) }

// OriginOf is ORIGIN, or `https://<Host>` of the request.
func (s *Settings) OriginOf(r *http.Request) string {
	if s.Origin != "" {
		return s.Origin
	}
	scheme, host := "https", r.Host
	if s.protocolHeader != "" {
		if v := r.Header.Get(s.protocolHeader); v != "" {
			scheme = v
		}
	}
	if s.hostHeader != "" {
		if v := r.Header.Get(s.hostHeader); v != "" {
			host = v
		}
	}
	return origin(scheme, host)
}

var warnAddress sync.Once

// Address is the client's address as a key for rate limits.
func (c *Call) Address() string { return c.settings.AddressOf(c.R) }

// AddressOf is the client's address as a key for rate limits: IPv4, or the /64 of an IPv6 address (one subscriber can use
// billions of addresses in it).
func (s *Settings) AddressOf(r *http.Request) string {
	raw, ok := s.clientAddress(r)
	if !ok {
		warnAddress.Do(func() { logs.Warn("server.client_address_unknown", "check", "ADDRESS_HEADER, XFF_DEPTH") })
		return "unknown"
	}
	return normalizeAddress(raw)
}

func (s *Settings) clientAddress(r *http.Request) (string, bool) {
	header := s.addressHeader
	if header == "" {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		return host, err == nil
	}
	value := r.Header.Get(header)
	if value == "" {
		return "", false
	}
	if strings.EqualFold(header, "x-forwarded-for") {
		value = strings.Join(r.Header.Values(header), ",")
		list := strings.Split(value, ",")
		if s.xffDepth > len(list) {
			return "", false
		}
		value = strings.TrimSpace(list[len(list)-s.xffDepth])
	}
	return value, true
}

func normalizeAddress(address string) string {
	addr, err := netip.ParseAddr(strings.Trim(strings.TrimSpace(address), "[]"))
	if err != nil {
		return address
	}
	addr = addr.WithZone("").Unmap()
	if addr.Is4() {
		return addr.String()
	}
	b := addr.As16()
	group := func(i int) string { return strconv.FormatUint(uint64(b[i])<<8|uint64(b[i+1]), 16) }
	return group(0) + ":" + group(2) + ":" + group(4) + ":" + group(6) + "::/64"
}

// cookie is hidden from scripts and sent over HTTPS only, except where the server itself is reached without it.
func (c *Call) cookie(name, value string) *http.Cookie {
	cookie := &http.Cookie{Name: name, Value: value, Path: "/", SameSite: http.SameSiteLaxMode, HttpOnly: true, Secure: true}
	u, err := url.Parse(c.Origin())
	if config.InsecureCookies() || err == nil && u.Scheme == "http" && u.Hostname() == "localhost" {
		cookie.Secure = false
	}
	return cookie
}

func (c *Call) setSessionCookie(token string, expires dates.Instant) {
	cookie := c.cookie(contract.SessionCookie, token)
	cookie.Expires = expires.Time()
	http.SetCookie(c.W, cookie)
}

func (c *Call) clearSessionCookie() {
	cookie := c.cookie(contract.SessionCookie, "")
	cookie.MaxAge = -1
	http.SetCookie(c.W, cookie)
}

// setLocaleCookie keeps the language the web app starts in, in step with the account's. The app reads and writes it.
func (c *Call) setLocaleCookie(locale string) {
	cookie := c.cookie(localeCookie, locale)
	cookie.HttpOnly = false
	cookie.MaxAge = localeCookieMaxAge
	http.SetCookie(c.W, cookie)
}

var bearerRE = regexp.MustCompile(`(?i)^Bearer(?:\s+(\S+)\s*)?$`)
var bearerSchemeRE = regexp.MustCompile(`(?i)^Bearer(\s|$)`)

// Identify works out who is calling: a bearer token on the versioned API (never falling back to the cookie when one is presented),
// else the session cookie.
func Identify(w http.ResponseWriter, r *http.Request, settings *Settings) (*Call, error) {
	c := &Call{W: w, R: r, settings: settings}
	s, now := db.Current().Session(), clock.Now()
	if header := r.Header.Get("Authorization"); Versioned(r.URL.Path) && bearerSchemeRE.MatchString(header) {
		var err error
		if m := bearerRE.FindStringSubmatch(header); m != nil && m[1] != "" {
			c.Principal, err = auth.VerifyToken(s, m[1], now)
		}
		return c, err
	}
	cookie, err := r.Cookie(contract.SessionCookie)
	if err != nil || cookie.Value == "" {
		return c, nil
	}
	principal, refreshed, err := auth.ValidateSession(s, cookie.Value, now)
	if err != nil {
		return c, err
	}
	c.Principal = principal
	if principal == nil {
		c.clearSessionCookie()
	} else if refreshed {
		c.setSessionCookie(cookie.Value, principal.Session.ExpiresAt)
	}
	return c, nil
}
