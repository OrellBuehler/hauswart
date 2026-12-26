// Command testserver is the server under the API tests (src/lib/testing/go-server.ts): the same handler as the real one,
// with a control endpoint and headers to set the database, the environment and the clock. It is no part of the program.
package main

import (
	"encoding/json/v2"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/paperless"
	"github.com/orellbuehler/hauswart/internal/process"
	"github.com/orellbuehler/hauswart/internal/push"
	"github.com/orellbuehler/hauswart/internal/web"
)

type control struct {
	Database string             `json:"database"`
	Env      map[string]*string `json:"env"`
	Now      int64              `json:"now"`
	Reset    bool               `json:"reset"`
	// Hooks is the address of the test process (hooks.go).
	Hooks string `json:"hooks"`
}

var handler http.Handler

func apply(c control) error {
	for name, value := range c.Env {
		if value == nil {
			os.Unsetenv(name)
		} else {
			os.Setenv(name, *value)
		}
	}
	clock.Set(c.Now)
	if c.Hooks != "" {
		hooks = c.Hooks
	}
	if c.Reset {
		auth.ResetLimiters()
	}
	if c.Database != "" {
		// Nothing of the test before may still run on the database that is closed here.
		core.SettleBackground()
		d, err := db.Open(c.Database)
		if err != nil {
			return err
		}
		if before := db.SetCurrent(d); before != nil {
			before.Close()
		}
	}
	settings, err := api.ReadSettings()
	if err != nil {
		return err
	}
	// As for the TypeScript server under test, a request's own address is the app's origin; ORIGIN still says what
	// links back to the app are built from.
	settings.Origin = ""
	handler, err = web.New(settings)
	return err
}

func main() {
	process.Main()
	logs.Verbose = true
	forwardLogs()
	push.Register()
	config.Version = os.Getenv("APP_VERSION")
	// A test waits for a slow push, but not for long.
	paperless.UploadPoll, paperless.UploadTimeout = 40*time.Millisecond, 2*time.Second
	os.Setenv("ADDRESS_HEADER", "x-test-address")
	os.Setenv("PROTOCOL_HEADER", "x-test-protocol")
	os.Setenv("HOST_HEADER", "x-test-host")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Println(listener.Addr().(*net.TCPAddr).Port)
	go func() {
		io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}()
	panic(http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/__control" {
			var c control
			err := json.UnmarshalRead(r.Body, &c)
			if err == nil {
				err = apply(c)
			}
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
			}
			return
		}
		if now, err := strconv.ParseInt(r.Header.Get("X-Test-Now"), 10, 64); err == nil {
			clock.Set(now)
		}
		if err := follow(r); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		// The answer leaves when this returns: a test sees what its request set off as done. A push alone answers while
		// its job still runs, so that a test can push again meanwhile; the next other request waits for it.
		push := strings.HasSuffix(r.URL.Path, "/push-to-documents")
		if !push {
			core.SettleBackground()
		}
		defer lockTargets(r.Header.Get("X-Test-Locked-Targets"))()
		handler.ServeHTTP(w, r)
		if !push {
			core.SettleBackground()
		}
	})))
}
