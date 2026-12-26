package netguard

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"sync"
	"time"
)

// ErrTooLarge is a body beyond the cap.
var ErrTooLarge = errors.New("the response is too large")

// ReadCapped reads a response body of at most limit bytes; a declared length beyond it is refused before reading.
func ReadCapped(res *http.Response, limit int64) ([]byte, error) {
	if res.ContentLength > limit {
		return nil, ErrTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err == nil && int64(len(data)) > limit {
		return nil, ErrTooLarge
	}
	return data, err
}

type guarded struct {
	allowLoopback bool
	transport     *http.Transport
}

// RoundTrip checks the host before every request, also one that reuses a connection.
func (g guarded) RoundTrip(r *http.Request) (*http.Response, error) {
	_, err := checkHost(r.Context(), hostName(r.URL), g.allowLoopback)
	// A name that does not resolve fails in the request itself.
	if refused, ok := errors.AsType[*PolicyError](err); ok {
		if r.Body != nil {
			r.Body.Close()
		}
		return nil, refused
	}
	return g.transport.RoundTrip(r)
}

func (g guarded) dial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	addresses, err := checkHost(ctx, host, g.allowLoopback)
	if err != nil {
		return nil, err
	}
	dialer := net.Dialer{Timeout: 30 * time.Second}
	// The lenient test policy looks nothing up.
	if len(addresses) == 0 {
		return dialer.DialContext(ctx, network, address)
	}
	for _, a := range addresses {
		var conn net.Conn
		if conn, err = dialer.DialContext(ctx, network, net.JoinHostPort(a, port)); err == nil {
			return conn, nil
		}
	}
	return nil, err
}

type clientKey struct{ allowLoopback, insecureTLS bool }

var (
	clientsMu sync.Mutex
	clients   = map[clientKey]*http.Client{}
)

// Client is for connected systems (the lenient policy). It connects only to addresses it checked, follows no redirect
// (the target could be another host that would receive the token; the caller sees the 3xx) and uses no proxy.
// insecureTLS skips certificate verification: the opt-in of a connection with a self-signed certificate. The deadline is
// the context's and covers the body.
func Client(allowLoopback, insecureTLS bool) *http.Client {
	key := clientKey{allowLoopback, insecureTLS}
	clientsMu.Lock()
	defer clientsMu.Unlock()
	if c := clients[key]; c != nil {
		return c
	}
	g := guarded{allowLoopback: allowLoopback}
	g.transport = &http.Transport{IdleConnTimeout: 30 * time.Second, MaxIdleConnsPerHost: 2}
	g.transport.DialContext = g.dial
	if insecureTLS {
		g.transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12}
	}
	c := &http.Client{
		Transport:     g,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	clients[key] = c
	return c
}
