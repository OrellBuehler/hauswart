package netguard

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/logs"
)

const (
	fetchTimeout      = 15 * time.Second
	fetchMaxRedirects = 3
	// The addresses of one name that are tried, one after the other, when the connection to the first fails.
	fetchMaxAddresses = 3
)

// FetchError is why a download failed: a code of the contract and a sentence for the caller.
type FetchError struct {
	Code, Message string
	// Status is that of the answer, for upstream_status.
	Status int
}

func (e *FetchError) Error() string { return e.Message }

// One sentence for every way a name or a connection can fail, so that none of them says what a name resolves to.
const (
	unreachableMessage = "The address could not be reached."
	timeoutMessage     = "The server did not answer in time."
)

// Fetch is what a download may take.
type Fetch struct {
	MaxBytes          int64
	UserAgent, Accept string
	// Timeout is for the whole exchange, lookups and body included; 0 is 15 seconds.
	Timeout time.Duration
}

var redirects = []int{301, 302, 303, 307, 308}

// Get downloads the file at an address a person or an assistant gave, under the strict policy: every hop is checked,
// resolved once and connected to what was checked, at most 3 redirects. It returns the bytes and the address they came
// from. The error is a *FetchError, or the caller's context's.
func (f Fetch) Get(ctx context.Context, address string) ([]byte, *url.URL, error) {
	timed, cancel := context.WithTimeout(ctx, or(f.Timeout, fetchTimeout))
	defer cancel()
	data, final, err := f.get(timed, address)
	if err == nil {
		return data, final, nil
	}
	if ctx.Err() != nil {
		return nil, nil, ctx.Err()
	}
	return nil, nil, classify(timed, err)
}

func or(d, fallback time.Duration) time.Duration {
	if d == 0 {
		return fallback
	}
	return d
}

func (f Fetch) get(ctx context.Context, address string) ([]byte, *url.URL, error) {
	current, ok := ParseURL(address)
	if !ok {
		return nil, nil, errInvalidURL
	}
	for hop := 0; ; hop++ {
		target, err := ResolvePublic(ctx, current)
		if err != nil {
			return nil, nil, err
		}
		res, err := send(ctx, http.MethodGet, current, target, http.Header{"Accept": {f.Accept}, "User-Agent": {f.UserAgent}}, nil)
		if err != nil {
			return nil, nil, err
		}
		next, data, err := f.answer(res, current, hop)
		res.Body.Close()
		if next == nil {
			return data, current, err
		}
		current = next
	}
}

// answer reads one response: the address to go on to, or the body.
func (f Fetch) answer(res *http.Response, current *url.URL, hop int) (*url.URL, []byte, error) {
	upstream := func(message string) error {
		return &FetchError{contract.FromURLErrorCodeUpstreamStatus, message, res.StatusCode}
	}
	if slices.Contains(redirects, res.StatusCode) {
		var next *url.URL
		if location := res.Header.Get("Location"); location != "" {
			if relative, err := current.Parse(location); err == nil {
				next, _ = ParseURL(relative.String())
			}
		}
		if next == nil {
			return nil, nil, upstream(fmt.Sprintf("The server answered %d without a usable address to go to.", res.StatusCode))
		}
		if hop >= fetchMaxRedirects {
			return nil, nil, &FetchError{Code: contract.FromURLErrorCodeTooManyRedirects,
				Message: fmt.Sprintf("The address redirects more than %d times.", fetchMaxRedirects)}
		}
		return next, nil, nil
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return nil, nil, upstream(fmt.Sprintf("The server answered %d.", res.StatusCode))
	}
	data, err := ReadCapped(res, f.MaxBytes)
	if errors.Is(err, ErrTooLarge) {
		return nil, nil, &FetchError{Code: contract.FromURLErrorCodeTooLarge, Message: "The file is too large."}
	}
	return nil, data, err
}

// Post sends a body to an address a browser gave (a push service) under the same rules, and answers the status alone: a
// redirect is not followed and what the server says is not read. The error is a *FetchError, or the caller's context's.
func Post(ctx context.Context, address string, header http.Header, body []byte, timeout time.Duration) (int, error) {
	timed, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	status, err := post(timed, address, header, body)
	if err == nil {
		return status, nil
	}
	if ctx.Err() != nil {
		return 0, ctx.Err()
	}
	return 0, classify(timed, err)
}

func post(ctx context.Context, address string, header http.Header, body []byte) (int, error) {
	u, ok := ParseURL(address)
	if !ok {
		return 0, errInvalidURL
	}
	target, err := ResolvePublic(ctx, u)
	if err != nil {
		return 0, err
	}
	res, err := send(ctx, http.MethodPost, u, target, header, body)
	if err != nil {
		return 0, err
	}
	res.Body.Close()
	return res.StatusCode, nil
}

// send makes one request. A name goes to the addresses that were checked
// for it, the first that can be connected to answers; the name stays the Host and what the certificate is verified
// against.
func send(ctx context.Context, method string, u *url.URL, target Target, header http.Header, body []byte) (*http.Response, error) {
	addresses := target.Addresses[:min(len(target.Addresses), fetchMaxAddresses)]
	if !target.Named || len(addresses) == 0 {
		addresses = []string{""}
	}
	var err error
	for _, checked := range addresses {
		transport := &http.Transport{DisableKeepAlives: true}
		transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
			if checked != "" {
				_, port, err := net.SplitHostPort(address)
				if err != nil {
					return nil, err
				}
				address = net.JoinHostPort(checked, port)
			}
			return (&net.Dialer{}).DialContext(ctx, network, address)
		}
		var req *http.Request
		if req, err = http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body)); err != nil {
			return nil, err
		}
		req.Header = header.Clone()
		var res *http.Response
		if res, err = transport.RoundTrip(req); err == nil {
			return res, nil
		}
		// The time is up for everybody: no other address will do better.
		if ctx.Err() != nil {
			break
		}
	}
	return nil, err
}

// classify turns a failure into what the caller is told and logs what it was, as a reason: never the address. A refusal
// that the text of the address decided is blocked_host; one that rests on what a name resolves to, a name that does not
// resolve and every failure of the connection are unreachable.
func classify(ctx context.Context, err error) *FetchError {
	var known *FetchError
	if errors.As(err, &known) {
		return known
	}
	failed := func(code, reason string, extra ...any) {
		logs.Warn("net.public_fetch_failed", append([]any{"code", code, "reason", reason}, extra...)...)
	}
	unreachable := &FetchError{Code: contract.FromURLErrorCodeUnreachable, Message: unreachableMessage}
	var refused *PolicyError
	var unresolved *UnresolvedError
	switch {
	case errors.As(err, &refused):
		if refused.ViaName {
			failed(unreachable.Code, refused.Reason, "via", "name")
			return unreachable
		}
		failed(contract.FromURLErrorCodeBlockedHost, refused.Reason, "via", "address")
		message := refused.Error()
		// Loopback is not for anybody here; the policy's sentence names administrators.
		if refused.Reason == Loopback {
			message = "Loopback addresses are not allowed."
		}
		return &FetchError{Code: contract.FromURLErrorCodeBlockedHost, Message: "This address is not allowed: " + message}
	case errors.As(err, &unresolved):
		failed(unreachable.Code, "unresolved")
	case ctx.Err() != nil:
		failed(unreachable.Code, "timeout")
		unreachable.Message = timeoutMessage
	default:
		extra := []any{"error", logs.Kind(err)}
		var errno syscall.Errno
		if errors.As(err, &errno) {
			extra = append(extra, "errno", unix.ErrnoName(errno))
		}
		failed(unreachable.Code, "connect", extra...)
	}
	return unreachable
}
