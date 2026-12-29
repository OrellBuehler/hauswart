// Command hauswart is the server: the API, the web app and the MCP server in one program.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"

	hauswart "github.com/orellbuehler/hauswart"
	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/jobs"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/mcp"
	"github.com/orellbuehler/hauswart/internal/process"
	"github.com/orellbuehler/hauswart/internal/push"
	"github.com/orellbuehler/hauswart/internal/secrets"
	"github.com/orellbuehler/hauswart/internal/web"
)

// version is set by the build (-ldflags "-X main.version=1.2.3").
var version = "dev"

const usage = `Usage: hauswart [command]

  serve     run the server (the default)
  mcp       serve the MCP tools over stdio for the server HAUSWART_URL names (HAUSWART_TOKEN)
  health    ask the running server whether it is well, for a container's health check
  version   print the version
`

func main() {
	// A job on hostile input (see internal/process) is this program started again.
	process.Main()
	config.Version = version
	if v := os.Getenv("APP_VERSION"); v != "" {
		config.Version = v
	}
	command := "serve"
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	var err error
	switch command {
	case "serve":
		err = serve()
	case "mcp":
		err = mcp.Run(context.Background(), config.Version)
	case "health":
		err = health()
	case "version":
		fmt.Println(config.Version)
	case "help", "-h", "--help":
		fmt.Print(usage)
	default:
		err = fmt.Errorf("unknown command %q\n\n%s", command, usage)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func address() string {
	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	return net.JoinHostPort(os.Getenv("HOST"), port)
}

func serve() error {
	// A household's server is idle nearly always: give memory back rather than keep it for the next request.
	if os.Getenv("GOGC") == "" {
		debug.SetGCPercent(50)
	}
	if err := errors.Join(secrets.Check(), config.CheckTimeZone(), push.CheckAppleKey()); err != nil {
		return err
	}
	settings, err := api.ReadSettings()
	if err != nil {
		return err
	}
	database, err := db.Open(config.DatabasePath())
	if err != nil {
		return fmt.Errorf("opening the database: %w", err)
	}
	defer database.Close()
	if err := database.Migrate(hauswart.Migrations); err != nil {
		return err
	}
	if err := core.RecordActivity(database); err != nil {
		return err
	}
	db.SetCurrent(database)
	if name := config.TwoFactorResetUsername(); name != "" {
		if err := auth.ResetTwoFactorOf(app.Background(), name); err != nil {
			return err
		}
	}
	work, err := background()
	if err != nil {
		return err
	}
	handler, err := web.New(settings)
	if err != nil {
		return err
	}
	server := web.NewHTTPServer(handler)
	listener, err := net.Listen("tcp", address())
	if err != nil {
		return err
	}
	logs.Info("server.listening", "address", listener.Addr().String(), "version", config.Version)

	stop, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	jobsEnded := jobs.Start(stop, work...)
	failed := make(chan error, 1)
	go func() { failed <- server.Serve(listener) }()
	select {
	case err := <-failed:
		return err
	case <-stop.Done():
	}
	logs.Info("server.stopping")
	ending, done := context.WithTimeout(context.Background(), 10*time.Second)
	defer done()
	// What is left of the ten seconds is for the jobs.
	requests, answered := context.WithTimeout(ending, 7*time.Second)
	defer answered()
	if err = server.Shutdown(requests); errors.Is(err, context.DeadlineExceeded) {
		logs.Warn("server.requests_cut_off")
		err = server.Close()
	}
	ended := make(chan struct{})
	go func() {
		jobsEnded()
		core.SettleBackground()
		close(ended)
	}()
	select {
	case <-ended:
	case <-ending.Done():
	}
	return err
}

func health() error {
	_, port, err := net.SplitHostPort(address())
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 3 * time.Second}
	res, err := client.Get("http://127.0.0.1:" + port + "/api/health")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("the server answers with %s", res.Status)
	}
	return nil
}
