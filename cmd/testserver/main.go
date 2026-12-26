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

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/process"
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
	handler, err = web.New(settings)
	return err
}

func main() {
	process.Main()
	logs.Verbose = true
	forwardLogs()
	config.Version = os.Getenv("APP_VERSION")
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
		defer lockTargets(r.Header.Get("X-Test-Locked-Targets"))()
		handler.ServeHTTP(w, r)
		// The answer leaves when this returns: a test sees what its request set off as done.
		core.SettleBackground()
	})))
}
