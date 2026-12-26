package mcp

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	requestTimeout = 30 * time.Second
	maxLine        = 10 << 20
)

// Serve speaks MCP as one JSON message per line until in ends. Requests run side by side, as a client may send several.
func (srv *Server) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	var (
		working sync.WaitGroup
		mu      sync.Mutex
		running = map[any]context.CancelFunc{}
	)
	defer working.Wait()
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 64<<10), maxLine)
	for lines.Scan() {
		v, err := schema.ParseJSON(lines.Bytes())
		if err != nil {
			continue
		}
		m, ok := parseMessage(v)
		if !ok || m.reply {
			continue
		}
		if m.id == nil {
			if params, ok := m.params.(*schema.Obj); ok && m.method == "notifications/cancelled" {
				mu.Lock()
				if cancel := running[params.Get("requestId")]; cancel != nil {
					cancel()
				}
				mu.Unlock()
			}
			continue
		}
		request, cancel := context.WithCancel(ctx)
		mu.Lock()
		running[m.id] = cancel
		mu.Unlock()
		working.Go(func() {
			defer cancel()
			response := srv.handle(request, m)
			mu.Lock()
			defer mu.Unlock()
			delete(running, m.id)
			// A cancelled request gets no answer.
			if response != nil && request.Err() == nil {
				out.Write(append(response, '\n'))
			}
		})
	}
	return lines.Err()
}

const configHelp = "Create a token of kind mcp under Settings > API tokens in hauswart (scope read, plus write to let Claude change things) and set HAUSWART_URL (e.g. https://hauswart.example.org) and HAUSWART_TOKEN."

var urlSchema = &schema.S{K: schema.String, Checks: []schema.Check{{Op: schema.OpURL, Msg: "must be an http(s) URL"}}}

// loadConfig reads the connection from the environment; the message names what is missing, never the token.
func loadConfig(env func(string) (string, bool)) (url, token string, err error) {
	var problems []string
	raw, set := env("HAUSWART_URL")
	if v, issues := urlSchema.Parse(raw); !set {
		problems = append(problems, "HAUSWART_URL: is not set")
	} else if len(issues) > 0 {
		problems = append(problems, "HAUSWART_URL: "+issues[0].Message)
	} else {
		url = strings.TrimRight(v.(string), "/")
	}
	raw, set = env("HAUSWART_TOKEN")
	if token = schema.Trim(raw); !set {
		problems = append(problems, "HAUSWART_TOKEN: is not set")
	} else if token == "" {
		problems = append(problems, "HAUSWART_TOKEN: must not be empty")
	}
	if len(problems) > 0 {
		return "", "", fmt.Errorf("Invalid configuration (%s). %s", strings.Join(problems, "; "), configHelp)
	}
	return url, token, nil
}

// transport sends a request over the network (the stdio server).
var transport = func() Do { return (&http.Client{Timeout: requestTimeout}).Do }

// Run serves MCP over stdio for the server and token the environment names.
func Run(ctx context.Context, version string) error {
	url, token, err := loadConfig(os.LookupEnv)
	var srv *Server
	if err == nil {
		srv, err = Connect(ctx, Options{Do: transport(), URL: url, Token: token, Version: version})
	}
	if err != nil {
		return fmt.Errorf("hauswart-mcp: %w", err)
	}
	// stdout carries the protocol; diagnostics go to stderr.
	fmt.Fprintf(os.Stderr, "hauswart-mcp: connected to %s, %d tools\n", url, len(srv.tools))
	return srv.Serve(ctx, os.Stdin, os.Stdout)
}
