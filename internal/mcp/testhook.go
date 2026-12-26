//go:build mcptest

package mcp

import (
	"errors"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
)

// What the TypeScript tests need to drive the stdio server (mcp/src/test-harness.ts): idempotency keys they chose, and
// requests that get no answer. Only a build with the tag mcptest has this.
func init() {
	if keys := os.Getenv("HAUSWART_TEST_KEYS"); keys != "" {
		list := strings.Split(keys, ",")
		var used atomic.Int64
		testHook = func(srv *Server) {
			srv.base.newKey = func() string { return list[int(used.Add(1)-1)%len(list)] }
		}
	}
	network := transport
	transport = func() Do {
		do := network()
		return func(req *http.Request) (*http.Response, error) {
			res, err := do(req)
			if err == nil && res.Header.Get("X-Test-Network-Error") != "" {
				res.Body.Close()
				return nil, errors.New(res.Header.Get("X-Test-Network-Error"))
			}
			return res, err
		}
	}
}
