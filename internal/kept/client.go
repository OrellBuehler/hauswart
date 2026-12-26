package kept

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Client of the Kept external API (/api/external/v1). Money is an integer in minor units.

const (
	requestTimeout = 15 * time.Second
	maxBytes       = 5 << 20
	pageSize       = 100
	maxPages       = 1000
	maxRetries     = 2
	baseDelay      = 500 * time.Millisecond
	maxDelay       = time.Minute
)

var messages = map[string]string{
	"invalid_url":      "Enter a valid http:// or https:// address without credentials.",
	"blocked_host":     "The address of Kept points to a link-local, cloud metadata or (for members) loopback address, which hauswart does not connect to.",
	"unauthorized":     "Kept rejected the access token.",
	"forbidden":        "The Kept user does not have permission for this request.",
	"not_found":        "Kept could not find the requested item.",
	"bad_request":      "Kept rejected the request.",
	"redirect":         "Kept answered with a redirect. Check that the address uses the right scheme (https) and host.",
	"timeout":          "Kept did not answer in time.",
	"network":          "Kept could not be reached.",
	"tls":              "The TLS certificate of Kept could not be verified. Fix the certificate or allow insecure TLS for this connection.",
	"server":           "Kept reported a server error.",
	"invalid_response": "Kept sent a response that could not be understood.",
	"too_large":        "The response from Kept is too large.",
	"rate_limited":     "Kept is limiting requests. Try again later.",
	"conflict":         "Kept refused the request because a limit was reached (at most 20 links per bill or transaction).",
	"invalid_input":    "The request to Kept was not valid.",
}

// failure is a failed call. Its text names the endpoint at most: never ids, response bodies, tokens or finance data.
type failure struct {
	code, message string
	// retryAfter is the seconds Kept asked us to wait.
	retryAfter *int
}

func (f *failure) Error() string { return f.message }
func (f *failure) Kind() string  { return f.code }

func fail(code, detail string) *failure {
	message := messages[code]
	if detail != "" {
		message = strings.TrimSuffix(message, ".") + " (" + detail + ")."
	}
	return &failure{code: code, message: message}
}

// webAddress is an http(s) address without credentials, query, fragment or trailing slash; a path prefix (a reverse
// proxy's) is kept.
func webAddress(raw string) (string, bool) {
	u, ok := netguard.ParseURL(js.Trim(raw))
	if !ok || u.Scheme != "http" && u.Scheme != "https" || u.User != nil && u.User.String() != "" {
		return "", false
	}
	return u.Scheme + "://" + u.Host + strings.TrimRight(u.EscapedPath(), "/"), true
}

// A token that could not stand in a header is refused before an error could quote it.
var tokenRE = regexp.MustCompile(`^[\x21-\x7e]+$`)

type client struct {
	base, token string
	http        *http.Client
	timeout     time.Duration
	// sleep waits before a retry; tests replace it.
	sleep func(context.Context, time.Duration) error
}

func newClient(connection core.ResolvedConnection) (*client, error) {
	base, ok := webAddress(connection.BaseURL)
	if !ok {
		return nil, fail("invalid_url", "")
	}
	if len(connection.Token) > 4096 || !tokenRE.MatchString(connection.Token) {
		return nil, fail("unauthorized", "the access token is not valid")
	}
	return &client{base: base, token: connection.Token, timeout: requestTimeout, sleep: sleep,
		http: netguard.Client(connection.AllowLoopback, connection.AllowInsecureTLS)}, nil
}

func sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

// call makes one request and answers the status and body of a 2xx answer; anything else is a *failure. route is the path
// without ids, for messages. Redirects are not followed: the target could be another host that would get the token.
func (k *client) call(ctx context.Context, method, route, path string, query url.Values, body any) (int, []byte, error) {
	ctx, cancel := context.WithTimeout(ctx, k.timeout)
	defer cancel()
	address := k.base + "/api/external/v1" + path
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, address, reader)
	if err != nil {
		return 0, nil, fail("invalid_url", "")
	}
	req.Header.Set("Authorization", "Bearer "+k.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := k.http.Do(req)
	if err != nil {
		return 0, nil, transportFailure(err)
	}
	defer res.Body.Close()
	switch status := res.StatusCode; {
	case status == http.StatusTooManyRequests || status >= 500:
		f := fail("server", "")
		if status == http.StatusTooManyRequests {
			f = fail("rate_limited", "")
		}
		f.retryAfter = parseRetryAfter(res.Header.Get("Retry-After"), time.Now())
		return 0, nil, f
	case status >= 200 && status < 300:
		data, err := netguard.ReadCapped(res, maxBytes)
		if errors.Is(err, netguard.ErrTooLarge) {
			return 0, nil, fail("too_large", "")
		}
		if err != nil {
			return 0, nil, transportFailure(err)
		}
		return status, data, nil
	case status >= 300 && status < 400:
		return 0, nil, fail("redirect", "")
	case status == http.StatusUnauthorized:
		return 0, nil, fail("unauthorized", "")
	case status == http.StatusForbidden:
		f := fail("forbidden", "")
		f.message = "The Kept token lacks the permission or category access needed for " + method + " " + route + "."
		return 0, nil, f
	case status == http.StatusNotFound:
		return 0, nil, fail("not_found", "")
	case status == http.StatusRequestTimeout:
		return 0, nil, fail("server", "")
	case status == http.StatusConflict:
		return 0, nil, fail("conflict", "")
	case status >= 400:
		return 0, nil, fail("bad_request", "")
	default:
		return 0, nil, fail("invalid_response", "status "+strconv.Itoa(status))
	}
}

func transportFailure(err error) *failure {
	var refused *netguard.PolicyError
	var slow net.Error
	var certificate *tls.CertificateVerificationError
	var record tls.RecordHeaderError
	var alert tls.AlertError
	switch {
	case errors.As(err, &refused):
		return fail("blocked_host", "")
	case errors.Is(err, context.DeadlineExceeded) || errors.As(err, &slow) && slow.Timeout():
		return fail("timeout", "")
	case errors.As(err, &certificate) || errors.As(err, &record) || errors.As(err, &alert):
		return fail("tls", "")
	}
	return fail("network", "the connection failed")
}

// parseRetryAfter reads `Retry-After` as whole seconds (0 to 3600), given as a number or a date; nil when unusable.
func parseRetryAfter(value string, now time.Time) *int {
	raw := js.Trim(value)
	seconds, err := strconv.Atoi(raw)
	if err != nil || len(raw) > 9 || raw[0] < '0' || raw[0] > '9' {
		at, err := http.ParseTime(raw)
		if err != nil {
			if at, err = time.Parse(time.RFC3339, raw); err != nil {
				return nil
			}
		}
		seconds = int(math.Ceil(at.Sub(now).Seconds()))
	}
	return new(min(3600, max(0, seconds)))
}

// withRetry repeats an idempotent read after a 429 or a 5xx answer, as long as Kept says to wait no longer than a minute.
func withRetry[T any](ctx context.Context, wait func(context.Context, time.Duration) error, read func() (T, error)) (T, error) {
	for attempt := 0; ; attempt++ {
		out, err := read()
		f, ok := errors.AsType[*failure](err)
		if !ok || attempt >= maxRetries || f.code != "rate_limited" && f.code != "server" {
			return out, err
		}
		delay := baseDelay << attempt
		switch {
		case f.retryAfter != nil:
			delay = time.Duration(*f.retryAfter) * time.Second
		case f.code == "rate_limited":
			delay = time.Duration(attempt+1) * time.Second
		}
		if delay > maxDelay {
			return out, err
		}
		if err := wait(ctx, delay); err != nil {
			return out, err
		}
	}
}

// decode reads an answer through its schema. The error names where the shape is wrong, never the value.
func decode[T any](data []byte, s *schema.S) (out T, err error) {
	v, err := schema.ParseJSON(data)
	if err != nil {
		return out, fail("invalid_response", "not JSON")
	}
	out, issues, err := schema.ParseInto[T](s, v)
	if err != nil {
		return out, fail("invalid_response", "unexpected shape")
	}
	if len(issues) > 0 {
		at := make([]string, len(issues[0].Path))
		for i, key := range issues[0].Path {
			at[i] = fmt.Sprint(key)
		}
		detail := "unexpected shape"
		if len(at) > 0 {
			detail += " at " + strings.Join(at, ".")
		}
		return out, fail("invalid_response", detail)
	}
	return out, nil
}

func get[T any](ctx context.Context, k *client, route, path string, query url.Values, s *schema.S) (out T, err error) {
	_, data, err := k.call(ctx, http.MethodGet, route, path, query, nil)
	if err != nil {
		return out, err
	}
	return decode[T](data, s)
}

// each walks a list that is paged by cursor and hands on every item. A page is retried after 429 and 5xx.
func each[T any](ctx context.Context, k *client, path string, item *schema.S, query url.Values, handle func(T)) error {
	if query == nil {
		query = url.Values{}
	}
	query.Set("limit", strconv.Itoa(pageSize))
	list := pageSchema(item)
	seen := map[string]bool{}
	for range maxPages {
		page, err := withRetry(ctx, k.sleep, func() (page[T], error) { return get[page[T]](ctx, k, path, path, query, list) })
		if err != nil {
			return err
		}
		for _, one := range page.Items {
			handle(one)
		}
		if page.NextCursor == nil {
			return nil
		}
		if seen[*page.NextCursor] {
			return fail("invalid_response", "pagination does not advance")
		}
		seen[*page.NextCursor] = true
		query.Set("cursor", *page.NextCursor)
	}
	return fail("invalid_response", "too many pages")
}

// segment is an id as part of a path.
func segment(id, what string) (string, error) {
	if id == "" || js.Len(id) > 128 || id == "." || id == ".." {
		return "", fail("invalid_input", what+" is not valid")
	}
	return url.PathEscape(id), nil
}

func (k *client) me(ctx context.Context) (me, error) {
	return get[me](ctx, k, "/me", "/me", nil, meSchema)
}

func (k *client) bill(ctx context.Context, id string) (b bill, err error) {
	escaped, err := segment(id, "bill id")
	if err != nil {
		return b, err
	}
	return get[bill](ctx, k, "/bills/{id}", "/bills/"+escaped, nil, billSchema)
}

const maxLabel = 200

// Control and invisible format characters (zero width, bidi overrides) can disguise text.
func disguised(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }

// upsertLink adds a link to a bill or transaction ("bills" or "transactions"), or refreshes the label of the identical one,
// and answers its id.
func (k *client) upsertLink(ctx context.Context, entity, id, label, address string) (string, error) {
	label = js.Trim(label)
	if label == "" || js.Len(label) > maxLabel || strings.IndexFunc(label, disguised) >= 0 {
		return "", fail("invalid_input", "label is not valid")
	}
	kind := strings.TrimSuffix(entity, "s")
	escaped, err := segment(id, kind+" id")
	if err != nil {
		return "", err
	}
	status, data, err := k.call(ctx, http.MethodPost, "/"+entity+"/{id}/links", "/"+entity+"/"+escaped+"/links", nil,
		map[string]string{"source": linkSource, "label": label, "url": address})
	if err != nil {
		return "", err
	}
	if status != http.StatusOK && status != http.StatusCreated {
		return "", fail("invalid_response", "status "+strconv.Itoa(status))
	}
	link, err := decode[link](data, linkSchema)
	if err != nil {
		return "", err
	}
	if link.EntityType != kind || link.EntityID != id {
		return "", fail("invalid_response", "link belongs to another entity")
	}
	return link.ID, nil
}

// deleteLink deletes any link of the token's user.
func (k *client) deleteLink(ctx context.Context, id string) error {
	escaped, err := segment(id, "link id")
	if err != nil {
		return err
	}
	_, _, err = k.call(ctx, http.MethodDelete, "/links/{linkId}", "/links/"+escaped, nil, nil)
	return err
}
