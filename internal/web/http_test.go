package web

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHangUp(t *testing.T) {
	const after = 400 * time.Millisecond
	type outcome struct {
		body string
		err  error
		gone error
	}
	seen := make(chan outcome, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /read", func(_ http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		seen <- outcome{string(body), err, r.Context().Err()}
	})
	mux.HandleFunc("POST /ignore", func(http.ResponseWriter, *http.Request) {})
	mux.HandleFunc("POST /work", func(_ http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		// Reading on at the end must not start the clock again.
		r.Body.Read(make([]byte, 1))
		select {
		case <-r.Context().Done():
		case <-time.After(3 * after):
		}
		seen <- outcome{string(body), err, r.Context().Err()}
	})
	server := httptest.NewServer(hangUp(mux, after))
	defer server.Close()

	// send posts to path with the parts of the body a pause apart and waits until the server answers or hangs up.
	send := func(t *testing.T, path string, length int, pause time.Duration, parts ...string) (status int, took time.Duration, c net.Conn) {
		c, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		start := time.Now()
		fmt.Fprintf(c, "POST %s HTTP/1.1\r\nHost: localhost\r\nContent-Length: %d\r\n\r\n", path, length)
		for _, part := range parts {
			io.WriteString(c, part)
			time.Sleep(pause)
		}
		c.SetReadDeadline(time.Now().Add(20 * after))
		res, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil {
			t.Fatalf("no answer after %v: %v", time.Since(start), err)
		}
		return res.StatusCode, time.Since(start), c
	}
	closed := func(t *testing.T, c net.Conn) {
		if _, err := c.Read(make([]byte, 1)); err != io.EOF {
			t.Errorf("the connection is still open: %v", err)
		}
	}

	t.Run("a body that stops", func(t *testing.T) {
		_, took, c := send(t, "/read", 100, 0, "{")
		if got := <-seen; got.err == nil || got.body != "{" {
			t.Errorf("read %q, %v", got.body, got.err)
		}
		if took < after/2 {
			t.Errorf("gave up after %v", took)
		}
		closed(t, c)
	})
	t.Run("a body that nobody reads", func(t *testing.T) {
		_, _, c := send(t, "/ignore", 100, 0, "{")
		closed(t, c)
	})
	t.Run("a slow body", func(t *testing.T) {
		send(t, "/read", 8, after/4, "a", "b", "c", "d", "e", "f", "g", "h")
		if got := <-seen; got.err != nil || got.body != "abcdefgh" {
			t.Errorf("read %q, %v", got.body, got.err)
		}
	})
	t.Run("work after the body", func(t *testing.T) {
		send(t, "/work", 2, 0, "{}")
		if got := <-seen; got.err != nil || got.body != "{}" || got.gone != nil {
			t.Errorf("read %q, %v; the request ended: %v", got.body, got.err, got.gone)
		}
	})
	t.Run("a client that is gone", func(t *testing.T) {
		c, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(c, "POST /work HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}")
		time.Sleep(after / 4)
		c.Close()
		if got := <-seen; got.gone != context.Canceled {
			t.Errorf("the request goes on: %v", got.gone)
		}
	})
	t.Run("the next request on the connection", func(t *testing.T) {
		c, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		answers := bufio.NewReader(c)
		for range 2 {
			fmt.Fprint(c, "POST /read HTTP/1.1\r\nHost: localhost\r\nContent-Length: 300000\r\n\r\n", strings.Repeat("x", 300_000))
			res, err := http.ReadResponse(answers, nil)
			if err != nil || res.Close {
				t.Fatalf("%+v, %v", res, err)
			}
			if got := <-seen; got.err != nil || len(got.body) != 300_000 {
				t.Errorf("read %d bytes, %v", len(got.body), got.err)
			}
			time.Sleep(3 * after / 2)
		}
	})
}
