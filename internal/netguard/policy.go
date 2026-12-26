// Package netguard says which addresses the server may connect to and connects only to what it checked.
//
// Two policies. The lenient one is for connected systems (integration addresses): they are self-hosted and sit on the
// same network, so private ranges are allowed; link-local and cloud metadata addresses never are, loopback only for
// administrators and household-wide connections. The strict one is for fetching an address a person or an assistant
// typed: public addresses only, on the standard ports, over http and https, without credentials. Names are resolved
// once and the connection goes to a checked address, so a name that answers differently the next time (DNS rebinding)
// is of no use.
package netguard

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Why an address is refused.
const (
	OK          = "ok"
	Metadata    = "metadata"
	LinkLocal   = "link_local"
	Loopback    = "loopback"
	Private     = "private"
	CGNAT       = "cgnat"
	UniqueLocal = "unique_local"
	Multicast   = "multicast"
	Unspecified = "unspecified"
	Reserved    = "reserved"
	Scheme      = "scheme"
	Credentials = "credentials"
	Port        = "port"
)

var messages = map[string]string{
	Metadata:    "Link-local and cloud metadata addresses are not allowed.",
	LinkLocal:   "Link-local and cloud metadata addresses are not allowed.",
	Loopback:    "Loopback addresses are only available to administrators.",
	Private:     "Addresses on a private network are not allowed.",
	CGNAT:       "Addresses of a carrier-grade NAT network are not allowed.",
	UniqueLocal: "Unique local addresses are not allowed.",
	Multicast:   "Multicast addresses are not allowed.",
	Unspecified: "Unspecified addresses are not allowed.",
	Reserved:    "Addresses reserved for special use are not allowed.",
	Scheme:      "Only http and https addresses are allowed.",
	Credentials: "An address with a user name or password is not allowed.",
	Port:        "Only the standard ports (80 and 443) are allowed.",
}

// PolicyError is a refused address. ViaName is set when the refusal rests on what a name resolves to, a fact about the
// network that an answer must not hand to whoever chose the name.
type PolicyError struct {
	Reason  string
	ViaName bool
}

func (e *PolicyError) Error() string { return messages[e.Reason] }

// Kind names the error in a log.
func (e *PolicyError) Kind() string { return "HostPolicyError" }

// UnresolvedError is a name the strict policy could not resolve to any address.
type UnresolvedError struct{ Cause error }

func (e *UnresolvedError) Error() string { return "The host name does not resolve." }
func (e *UnresolvedError) Unwrap() error { return e.Cause }

const metadataName = "metadata.google.internal"

var errInvalidURL = errors.New("not a web address")

// Resolver answers a name with its addresses.
type Resolver func(ctx context.Context, host string) ([]string, error)

var testPolicy atomic.Pointer[struct {
	lenient  bool
	resolver Resolver
}]

// SetTestPolicy is for tests only: lenient allows loopback and any port and resolves no names (fake servers run on
// 127.0.0.1 and example.org names); a resolver answers name lookups instead of the system. Never used by the server.
func SetTestPolicy(lenient bool, resolver Resolver) {
	testPolicy.Store(&struct {
		lenient  bool
		resolver Resolver
	}{lenient, resolver})
}

func lenient() bool {
	p := testPolicy.Load()
	return p != nil && p.lenient
}

// lookup resolves a name; no addresses and no error under the lenient test policy, which looks nothing up.
func lookup(ctx context.Context, host string) ([]string, error) {
	if p := testPolicy.Load(); p != nil {
		if p.resolver != nil {
			return p.resolver(ctx, host)
		}
		if p.lenient {
			return nil, nil
		}
	}
	found, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	out := make([]string, len(found))
	for i, a := range found {
		out[i] = a.String()
	}
	return out, err
}

// groups are the eight 16-bit groups of an IPv6 address.
func groups(a netip.Addr) (g [8]uint16) {
	b := a.As16()
	for i := range g {
		g[i] = uint16(b[2*i])<<8 | uint16(b[2*i+1])
	}
	return g
}

func zeros(g []uint16) bool { return !slices.ContainsFunc(g, func(v uint16) bool { return v != 0 }) }

// parse reads an address as a resolver or a URL writes it, with or without brackets and a zone.
func parse(ip string) (netip.Addr, bool) {
	ip = strings.TrimSuffix(strings.TrimPrefix(ip, "["), "]")
	a, err := netip.ParseAddr(ip)
	return a.WithZone(""), err == nil
}

func embedded(hi, lo uint16) netip.Addr {
	return netip.AddrFrom4([4]byte{byte(hi >> 8), byte(hi), byte(lo >> 8), byte(lo)})
}

var metadataV4 = netip.MustParseAddr("100.100.100.200")

// ClassifyAddress is the class of an address for connected systems; what is no address is OK (names are resolved first).
func ClassifyAddress(ip string) string {
	a, ok := parse(ip)
	if !ok {
		return OK
	}
	if a.Is4() {
		b := a.As4()
		switch {
		case a == metadataV4:
			return Metadata
		case b[0] == 169 && b[1] == 254:
			return LinkLocal
		case b[0] == 127 || b[0] == 0:
			return Loopback
		}
		return OK
	}
	g := groups(a)
	switch {
	case zeros(g[:7]) && g[7] <= 1:
		return Loopback
	// IPv4-mapped, IPv4-compatible and NAT64 spellings are judged by the address they carry.
	case zeros(g[:5]) && g[5] == 0xffff, zeros(g[:6]), g[0] == 0x64 && g[1] == 0xff9b && zeros(g[2:6]):
		return ClassifyAddress(embedded(g[6], g[7]).String())
	case g[0] == 0xfd00 && g[1] == 0x0ec2 && zeros(g[2:7]) && g[7] == 0x254:
		return Metadata
	case g[0]&0xffc0 == 0xfe80:
		return LinkLocal
	}
	return OK
}

// The ranges of IPv4 that are not public internet addresses; the first that contains an address names it.
var nonPublicV4 = []struct {
	prefix netip.Prefix
	class  string
}{
	{netip.MustParsePrefix("100.100.100.200/32"), Metadata},
	{netip.MustParsePrefix("169.254.0.0/16"), LinkLocal},
	{netip.MustParsePrefix("127.0.0.0/8"), Loopback},
	{netip.MustParsePrefix("0.0.0.0/8"), Unspecified},
	{netip.MustParsePrefix("10.0.0.0/8"), Private},
	{netip.MustParsePrefix("172.16.0.0/12"), Private},
	{netip.MustParsePrefix("192.168.0.0/16"), Private},
	{netip.MustParsePrefix("100.64.0.0/10"), CGNAT},
	{netip.MustParsePrefix("224.0.0.0/4"), Multicast},
	{netip.MustParsePrefix("192.0.0.0/24"), Reserved},
	{netip.MustParsePrefix("192.0.2.0/24"), Reserved},
	{netip.MustParsePrefix("198.18.0.0/15"), Reserved},
	{netip.MustParsePrefix("198.51.100.0/24"), Reserved},
	{netip.MustParsePrefix("203.0.113.0/24"), Reserved},
	{netip.MustParsePrefix("240.0.0.0/4"), Reserved},
}

// ClassifyPublicAddress is OK only for a public internet address.
func ClassifyPublicAddress(ip string) string {
	a, ok := parse(ip)
	if !ok {
		return OK
	}
	if a.Is4() {
		for _, r := range nonPublicV4 {
			if r.prefix.Contains(a) {
				return r.class
			}
		}
		return OK
	}
	g := groups(a)
	carried := func(hi, lo uint16) string { return ClassifyPublicAddress(embedded(hi, lo).String()) }
	switch first := g[0]; {
	case zeros(g[:7]) && g[7] == 0:
		return Unspecified
	case zeros(g[:7]) && g[7] == 1:
		return Loopback
	case zeros(g[:5]) && g[5] == 0xffff, zeros(g[:6]):
		return carried(g[6], g[7])
	// NAT64: the well-known prefix carries an IPv4 address, the local-use prefix is a private network.
	case first == 0x64 && g[1] == 0xff9b && zeros(g[2:6]):
		return carried(g[6], g[7])
	case first == 0x64 && g[1] == 0xff9b && g[2] == 1:
		return Private
	case first == 0xfd00 && g[1] == 0x0ec2 && zeros(g[2:7]) && g[7] == 0x254:
		return Metadata
	case first&0xffc0 == 0xfe80:
		return LinkLocal
	case first&0xffc0 == 0xfec0:
		return Private
	case first&0xfe00 == 0xfc00:
		return UniqueLocal
	case first&0xff00 == 0xff00:
		return Multicast
	// 6to4 carries an IPv4 address in the next 32 bits.
	case first == 0x2002:
		return carried(g[1], g[2])
	// Only global unicast (2000::/3) is public, without Teredo and the documentation ranges.
	case first&0xe000 != 0x2000, first == 0x2001 && g[1] == 0, first == 0x2001 && g[1] == 0x0db8,
		first == 0x3fff && g[1] < 0x1000:
		return Reserved
	}
	return OK
}

// ParseURL reads an address as `new URL()` does for what matters here: the host of an http or https address is
// canonical (lower case, IDN as punycode, every spelling of an IP address as the address).
func ParseURL(raw string) (*url.URL, bool) {
	u, ok := schema.ParseURL(raw)
	if !ok || u.Scheme != "http" && u.Scheme != "https" {
		return u, ok
	}
	host := u.Hostname()
	if strings.HasPrefix(u.Host, "[") {
		host = "[" + host + "]"
	}
	host, ok = contract.CanonicalHost(host)
	if !ok {
		return nil, false
	}
	if port := u.Port(); port != "" && port != defaultPorts[u.Scheme] {
		host += ":" + port
	}
	// The path and query of schema.ParseURL are as written; parse them as a URL to have them escaped once.
	rest := u.Path
	if u.RawQuery != "" {
		rest += "?" + u.RawQuery
	}
	out, err := url.Parse(u.Scheme + "://" + host + rest)
	if err != nil {
		out, err = url.Parse(u.Scheme + "://" + host + strings.ReplaceAll(rest, "%", "%25"))
	}
	if err != nil {
		return nil, false
	}
	out.User = u.User
	return out, true
}

var defaultPorts = map[string]string{"http": "80", "https": "443"}

// BaseURL is an address as it is stored and put in front of paths: http or https without credentials, query or
// fragment, and without a trailing slash (the path prefix of a reverse proxy stays). False for anything else.
func BaseURL(raw string) (string, bool) {
	u, ok := ParseURL(strings.TrimSpace(raw))
	if !ok || u.Scheme != "http" && u.Scheme != "https" || u.User != nil && u.User.String() != "" {
		return "", false
	}
	return u.Scheme + "://" + u.Host + strings.TrimRight(u.EscapedPath(), "/"), true
}

// HostAllowed says whether the host of the address is on an allow-list of `host` or `host:port` entries. Hosts match
// exactly; an entry without a port allows every port of the host.
func HostAllowed(address string, allowlist []string) bool {
	u, ok := ParseURL(address)
	if !ok {
		return false
	}
	host := strings.TrimSuffix(u.Host, ":"+u.Port())
	port := u.Port()
	if port == "" {
		port = defaultPorts[u.Scheme]
	}
	return slices.ContainsFunc(allowlist, func(entry string) bool {
		normal, ok := contract.NormalizeHostEntry(entry)
		if !ok {
			return false
		}
		return normal == host || normal == host+":"+port
	})
}

// hostName is the host of a URL as the policies look at it.
func hostName(u *url.URL) string { return strings.ToLower(strings.TrimSuffix(u.Hostname(), ".")) }

// checkHost are the addresses of a host of a connected system, all allowed. A name that does not resolve has none.
func checkHost(ctx context.Context, host string, allowLoopback bool) ([]string, error) {
	if host == metadataName {
		return nil, &PolicyError{Reason: Metadata}
	}
	addresses := []string{host}
	if _, literal := parse(host); !literal {
		var err error
		if addresses, err = lookup(ctx, host); err != nil {
			return nil, err
		}
	}
	for _, a := range addresses {
		if class := ClassifyAddress(a); class != OK && !(class == Loopback && (allowLoopback || lenient())) {
			return nil, &PolicyError{Reason: class}
		}
	}
	return addresses, nil
}

// AssertHostAllowed is a *PolicyError when the host of the address is, or resolves to, an address that may not be
// connected to. A name that does not resolve passes: the request itself fails then.
func AssertHostAllowed(ctx context.Context, address string, allowLoopback bool) error {
	u, ok := ParseURL(address)
	if !ok {
		return errInvalidURL
	}
	_, err := checkHost(ctx, hostName(u), allowLoopback)
	if refused, ok := errors.AsType[*PolicyError](err); ok {
		return refused
	}
	return nil
}

// Target is where a request for a checked address may connect.
type Target struct {
	// Addresses are all checked, each once, IPv4 first. Empty only for a name under the lenient test policy.
	Addresses []string
	// Named says that the host is a name: the connection goes to one of Addresses with the name as Host.
	Named bool
}

// ResolvePublic is the strict policy for an address somebody typed. The error is a *PolicyError, an *UnresolvedError or
// the context's.
func ResolvePublic(ctx context.Context, u *url.URL) (Target, error) {
	switch {
	case u.Scheme != "http" && u.Scheme != "https":
		return Target{}, &PolicyError{Reason: Scheme}
	case u.User != nil && u.User.String() != "" && u.User.String() != ":":
		return Target{}, &PolicyError{Reason: Credentials}
	case u.Port() != "" && !lenient():
		return Target{}, &PolicyError{Reason: Port}
	}
	host := hostName(u)
	if host == metadataName {
		return Target{}, &PolicyError{Reason: Metadata}
	}
	_, literal := parse(host)
	// localhost is loopback by definition (RFC 6761): no lookup can say otherwise, and none is made.
	if !literal && !lenient() && (host == "localhost" || strings.HasSuffix(host, ".localhost")) {
		return Target{}, &PolicyError{Reason: Loopback}
	}
	addresses := []string{host}
	if !literal {
		if err := ctx.Err(); err != nil {
			return Target{}, err
		}
		var err error
		if addresses, err = lookup(ctx, host); err != nil {
			if ctx.Err() != nil {
				return Target{}, ctx.Err()
			}
			return Target{}, &UnresolvedError{err}
		}
		if len(addresses) == 0 && !lenient() {
			return Target{}, &UnresolvedError{}
		}
	}
	t := Target{Named: !literal}
	for _, a := range addresses {
		if class := ClassifyPublicAddress(a); class != OK && !(class == Loopback && lenient()) {
			return Target{}, &PolicyError{Reason: class, ViaName: !literal}
		}
		if !slices.Contains(t.Addresses, a) {
			t.Addresses = append(t.Addresses, a)
		}
	}
	slices.SortStableFunc(t.Addresses, func(a, b string) int { return family(a) - family(b) })
	return t, nil
}

func family(ip string) int {
	if a, ok := parse(ip); ok && a.Is4() {
		return 4
	}
	return 6
}
