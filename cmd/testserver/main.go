// Command testserver is the server under the API tests (src/lib/testing/go-server.ts): the same handler as the real one,
// with a control endpoint and headers to set the database, the environment and the clock. With the argument mcp it is the
// stdio MCP server of the MCP tests (tests/mcp/harness.ts). It is no part of the program.
package main

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart"
	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/mcp"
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
	// Migrate is the path of a new database to make.
	Migrate string `json:"migrate"`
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
	if c.Migrate != "" {
		return migrated(c.Migrate, hauswart.Migrations)
	}
	if c.Database != "" {
		// Nothing of the test before may still run on the database that is closed here.
		core.SettleBackground()
		d, err := db.Open(c.Database)
		if err != nil {
			return err
		}
		if err := core.RecordActivity(d); err != nil {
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

// migrated brings a database up to date, a new one too.
func migrated(path string, files fs.FS) error {
	d, err := db.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(d.Migrate(files), d.Close())
}

func main() {
	process.Main()
	// The tests of the MCP tools start it as `hauswart mcp`.
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		if err := mcp.Run(context.Background(), os.Getenv("APP_VERSION")); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	// The tests of the migrations: migrate <database> <folder of drizzle/> <now>.
	if len(os.Args) > 1 && os.Args[1] == "migrate" {
		now, err := strconv.ParseInt(os.Args[4], 10, 64)
		if err == nil {
			clock.Set(now)
			err = migrated(os.Args[2], os.DirFS(os.Args[3]))
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	logs.Verbose = true
	db.ReportsMustWork = true
	forwardLogs()
	push.Register()
	apple := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	apple.EnableHTTP2 = true
	apple.StartTLS()
	push.SetTestApple(apple.URL, apple.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs)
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
		if err := follow(r); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if r.URL.Path == "/__core" {
			if err := runCore(w, r); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
			}
			core.SettleBackground()
			return
		}
		if now, err := strconv.ParseInt(r.Header.Get("X-Test-Now"), 10, 64); err == nil {
			clock.Set(now)
		}
		// The answer leaves when this returns: a test sees what its request set off as done. A push alone answers while
		// its job still runs, so that a test can push again meanwhile; the next other request waits for it.
		push := strings.HasSuffix(r.URL.Path, "/push-to-documents")
		if !push {
			core.SettleBackground()
		}
		handler.ServeHTTP(w, r)
		if !push {
			core.SettleBackground()
		}
	})))
}
