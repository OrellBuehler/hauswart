package paperless

import (
	"context"
	"crypto/tls"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/netguard"
)

const (
	firstVersion  = 9
	secondVersion = 10
	maxPages      = 200
	listPageSize  = 100
)

// client is one place for every call to Paperless: auth, the API version, redirects, deadlines and size limits. It serves
// one operation, so the version is negotiated anew each time.
type client struct {
	base, token string
	http        *http.Client
	version     int
	// serverVersion is the release of the last answer, "" when it did not say.
	serverVersion                           string
	timeout, downloadTimeout, uploadTimeout time.Duration
	maxDownload, maxUpload, maxJSON         int64
}

// payload is the body of a request; open reads it from its start, once for each attempt.
type payload struct {
	contentType string
	length      int64
	open        func() (io.ReadCloser, error)
}

var messages = map[string]string{
	"invalid_url":      "Enter a valid http:// or https:// address without credentials.",
	"blocked_host":     "The address of Paperless points to a link-local, cloud metadata or (for members) loopback address, which hauswart does not connect to.",
	"unauthorized":     "Paperless rejected the access token.",
	"forbidden":        "The Paperless user does not have permission for this request.",
	"not_found":        "Paperless could not find the requested item.",
	"bad_request":      "Paperless rejected the request.",
	"redirect":         "Paperless answered with a redirect. Check that the address uses the right scheme (https) and host.",
	"timeout":          "Paperless did not answer in time.",
	"network":          "Paperless could not be reached.",
	"tls":              "The TLS certificate of Paperless could not be verified. Fix the certificate or allow insecure TLS for this connection.",
	"server":           "Paperless reported a server error.",
	"invalid_response": "Paperless sent a response that could not be understood.",
	"too_large":        "The response from Paperless is too large.",
	"version":          "The Paperless API version is not supported. Paperless-ngx 2.16 or newer is required.",
	"invalid_input":    "The request to Paperless was not valid.",
}

// fail is a failure of a call, with a detail in brackets. It never carries response bodies, tokens or document content.
func fail(code, detail string) *core.IntegrationError {
	message := messages[code]
	if detail != "" {
		message = strings.TrimSuffix(message, ".") + " (" + detail + ")."
	}
	return &core.IntegrationError{Code: code, Message: message}
}

// classify turns what a request or the reading of a body failed with into the client's error.
func classify(err error) error {
	var known *core.IntegrationError
	var refused *netguard.PolicyError
	var certificate *tls.CertificateVerificationError
	var network net.Error
	code, detail := "network", "the connection failed"
	switch {
	case errors.As(err, &known):
		return known
	case errors.As(err, &refused):
		code, detail = "blocked_host", ""
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled), errors.As(err, &network) && network.Timeout():
		code, detail = "timeout", ""
	case errors.As(err, &certificate), strings.Contains(err.Error(), "tls:"), strings.Contains(err.Error(), "x509:"):
		code, detail = "tls", ""
	}
	failure := fail(code, detail)
	failure.Cause = err
	return failure
}

func newClient(conn core.ResolvedConnection) (*client, error) {
	base, ok := netguard.BaseURL(conn.BaseURL)
	if !ok {
		return nil, fail("invalid_url", "")
	}
	// Checked before it can reach a header, where an error would quote it.
	unsafe := func(r rune) bool { return r < 0x21 || r > 0x7e }
	if conn.Token == "" || len(conn.Token) > 4096 || strings.ContainsFunc(conn.Token, unsafe) {
		return nil, fail("unauthorized", "the access token is not valid")
	}
	return &client{base: base, token: conn.Token, http: netguard.Client(conn.AllowLoopback, conn.AllowInsecureTLS),
		version: firstVersion, timeout: 15 * time.Second, downloadTimeout: time.Minute, uploadTimeout: 2 * time.Minute,
		maxDownload: 25 << 20, maxUpload: 50 << 20, maxJSON: 10 << 20}, nil
}

// url is `{base}/api/<path>/`, always with the trailing slash Paperless requires.
func (cl *client) url(path string, query url.Values) string {
	address := cl.base + "/api/" + strings.Trim(path, "/") + "/"
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	return address
}

type cancelling struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (b cancelling) Close() error {
	defer b.cancel()
	return b.ReadCloser.Close()
}

// fetch makes one request. The deadline covers the body; closing the body ends it.
func (cl *client) fetch(ctx context.Context, method, address, accept string, body *payload, timeout time.Duration) (*http.Response, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	var reader io.ReadCloser
	if body != nil {
		var err error
		if reader, err = body.open(); err != nil {
			cancel()
			return nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, address, reader)
	if err != nil {
		cancel()
		return nil, fail("invalid_url", "")
	}
	req.Header.Set("Authorization", "Token "+cl.token)
	req.Header.Set("Accept", accept)
	if body != nil {
		req.ContentLength = body.length
		req.Header.Set("Content-Type", body.contentType)
	}
	res, err := cl.http.Do(req)
	if err != nil {
		cancel()
		return nil, classify(err)
	}
	if v := res.Header.Get("X-Version"); v != "" {
		cl.serverVersion = v
	}
	res.Body = cancelling{res.Body, cancel}
	return res, nil
}

// check passes 2xx through; anything else closes the body and says what happened.
func check(res *http.Response) error {
	status := res.StatusCode
	if status >= 200 && status < 300 {
		return nil
	}
	res.Body.Close()
	switch {
	case status == http.StatusNotAcceptable:
		return fail("version", "")
	case status >= 300 && status < 400:
		return fail("redirect", "")
	case status == http.StatusUnauthorized:
		return fail("unauthorized", "")
	case status == http.StatusForbidden:
		return fail("forbidden", "")
	case status == http.StatusNotFound:
		return fail("not_found", "")
	case status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status >= 500:
		return fail("server", "")
	case status >= 400:
		return fail("bad_request", "")
	}
	return fail("invalid_response", "status "+strconv.Itoa(status))
}

// answer is what a response body is read into; invalid names the first field that does not fit, "-" for none.
type answer interface{ invalid() string }

// valid is what invalid answers for a value that fits.
const valid = "-"

func badShape(at string) error {
	if at == "" {
		return fail("invalid_response", "unexpected shape")
	}
	return fail("invalid_response", "unexpected shape at "+at)
}

func decode(data []byte, into answer) error {
	err := json.Unmarshal(data, into, jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true))
	var semantic *json.SemanticError
	switch {
	case errors.As(err, &semantic):
		return badShape(strings.ReplaceAll(strings.TrimPrefix(string(semantic.JSONPointer), "/"), "/", "."))
	case err != nil:
		return fail("invalid_response", "not JSON")
	}
	if at := into.invalid(); at != valid {
		return badShape(at)
	}
	return nil
}

// call sends a JSON API request and reads the answer. A 406 is retried once with the other API version.
func (cl *client) call(ctx context.Context, method, path string, query url.Values, body *payload, timeout time.Duration, into answer) error {
	address := cl.url(path, query)
	attempt := func(version int) (*http.Response, error) {
		return cl.fetch(ctx, method, address, "application/json; version="+strconv.Itoa(version), body, timeout)
	}
	res, err := attempt(cl.version)
	if err == nil && res.StatusCode == http.StatusNotAcceptable {
		res.Body.Close()
		other := firstVersion + secondVersion - cl.version
		if res, err = attempt(other); err == nil && res.StatusCode != http.StatusNotAcceptable {
			cl.version = other
		}
	}
	if err != nil {
		return err
	}
	if err := check(res); err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := netguard.ReadCapped(res, cl.maxJSON)
	if errors.Is(err, netguard.ErrTooLarge) {
		return fail("too_large", "")
	}
	if err != nil {
		return classify(err)
	}
	return decode(data, into)
}

func (cl *client) get(ctx context.Context, path string, query url.Values, into answer) error {
	return cl.call(ctx, http.MethodGet, path, query, nil, cl.timeout, into)
}

func (cl *client) send(ctx context.Context, method, path string, value any, into answer) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	body := &payload{"application/json", int64(len(data)), func() (io.ReadCloser, error) {
		return io.NopCloser(strings.NewReader(string(data))), nil
	}}
	return cl.call(ctx, method, path, nil, body, cl.timeout, into)
}

// pages walks a paginated list. `next` addresses are never followed as given (a proxy may have put the wrong host in
// them): only their query is used, against the configured address.
func pages[T item](ctx context.Context, cl *client, path string, query url.Values, yield func([]T) error) error {
	for range maxPages {
		var p page[T]
		if err := cl.get(ctx, path, query, &p); err != nil {
			return err
		}
		if err := yield(p.Results); err != nil {
			return err
		}
		if p.Next == nil || *p.Next == "" {
			return nil
		}
		next, err := url.Parse(*p.Next)
		if err != nil {
			return fail("invalid_response", "bad next link")
		}
		following := next.Query()
		if following.Encode() == query.Encode() {
			return fail("invalid_response", "pagination does not advance")
		}
		query = following
	}
	return fail("invalid_response", "too many pages")
}

// all is every entry of a list.
func all[T item](ctx context.Context, cl *client, path string) ([]T, error) {
	var out []T
	err := pages(ctx, cl, path, url.Values{"page_size": {strconv.Itoa(listPageSize)}}, func(items []T) error {
		out = append(out, items...)
		return nil
	})
	return out, err
}
