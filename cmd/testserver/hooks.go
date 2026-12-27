package main

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/paperless"
	"github.com/orellbuehler/hauswart/internal/row"
)

// What only the test process can answer is asked there (src/lib/testing/go-server.ts): the names of its host resolver and
// the adapters a test registered. Every log line goes there too, so that a test sees it on its console.
var hooks string

var hookClient = &http.Client{Transport: &http.Transport{}, Timeout: time.Minute}

func ask(ctx context.Context, path string, in, out any) error {
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hooks+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	res, err := hookClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("the test process refused %s: %d", path, res.StatusCode)
	}
	if out == nil {
		return nil
	}
	return json.UnmarshalRead(res.Body, out)
}

func forwardLogs() {
	logs.Observe = func(level string, line []byte) {
		if hooks == "" {
			return
		}
		// The line is on the terminal too, and logging here would not end.
		_ = ask(context.Background(), "/log", map[string]string{"level": level, "line": strings.TrimSuffix(string(line), "\n")}, nil)
	}
}

func resolve(ctx context.Context, host string) ([]string, error) {
	var out struct {
		Addresses []string `json:"addresses"`
		Error     *string  `json:"error"`
	}
	if err := ask(ctx, "/resolve", map[string]string{"host": host}, &out); err != nil {
		return nil, err
	}
	if out.Error != nil {
		return nil, errors.New(*out.Error)
	}
	return out.Addresses, nil
}

func remoteFinance(kind string) core.FinanceProvider {
	return core.FinanceProvider{Kind: kind,
		Sync: func(ctx context.Context, c *app.Ctx, connection row.Connection) (core.FinanceSyncResult, error) {
			result, err := call[struct {
				OK    bool             `json:"ok"`
				Error *remoteError     `json:"error"`
				Stats map[string]int64 `json:"stats"`
			}](ctx, kind, "financeSync", map[string]any{"now": c.Now,
				"connection": map[string]any{"id": connection.ID, "userId": connection.UserID}})
			out := core.FinanceSyncResult{OK: result.OK, Stats: result.Stats}
			if e := result.Error; e != nil && e.Code != nil {
				out.Error = &core.IntegrationError{Code: *e.Code, Message: e.Message}
			}
			return out, err
		}}
}

// seams is what the test process has registered at the moment of a call.
type seams struct {
	Lenient     bool            `json:"lenient"`
	Resolver    bool            `json:"resolver"`
	Adapters    []remoteAdapter `json:"adapters"`
	OwnAdapters []string        `json:"ownAdapters"`
	Finance     []string        `json:"finance"`
	Calendars   []string        `json:"calendars"`
	Channels    []string        `json:"channels"`
}

var followed struct {
	sync.Mutex
	header string
	remove []func()
}

// follow takes the seams over from the header of a call.
func follow(r *http.Request) error {
	followed.Lock()
	defer followed.Unlock()
	header := r.Header.Get("X-Test-Seams")
	if header == followed.header {
		return nil
	}
	var s seams
	if err := json.Unmarshal([]byte(header), &s); err != nil {
		return err
	}
	followed.header = header
	var resolver netguard.Resolver
	if s.Resolver {
		resolver = resolve
	}
	netguard.SetTestPolicy(s.Lenient, resolver)
	for _, remove := range followed.remove {
		remove()
	}
	followed.remove = nil
	for _, a := range s.Adapters {
		followed.remove = append(followed.remove, core.Integrations.Register(a.Kind, a.proxy()))
	}
	for _, kind := range s.OwnAdapters {
		followed.remove = append(followed.remove, ownAdapters[kind]())
	}
	for _, kind := range s.Finance {
		followed.remove = append(followed.remove, core.FinanceProviders.Register(kind, remoteFinance(kind)))
	}
	for _, kind := range s.Calendars {
		followed.remove = append(followed.remove, core.CalendarProviders.Register(kind, remoteCalendars(kind)))
	}
	for _, name := range s.Channels {
		followed.remove = append(followed.remove, core.NotificationChannels.Register(name, remoteChannel(name)))
	}
	return nil
}

var ownAdapters = map[string]func() (remove func()){paperless.Kind: paperless.Register}

type remoteChannel string

func (name remoteChannel) Deliver(ctx context.Context, _ *app.Ctx, n core.DeliverableNotification, to core.Recipient,
	actions []core.ChannelAction, targets []string) ([]core.DeliveryOutcome, error) {
	offered := make([]map[string]string, len(actions))
	for i, a := range actions {
		offered[i] = map[string]string{"id": a.ID, "kind": a.Kind}
	}
	request := map[string]any{"actions": offered}
	// Without targets the channel serves all; an empty list would mean none.
	if targets != nil {
		request["targets"] = targets
	}
	outcomes, err := outcome[[]struct {
		Status string `json:"status"`
		Target string `json:"target"`
		Error  string `json:"error"`
	}](ctx, "/deliver", map[string]any{"channel": string(name), "args": []any{
		map[string]any{"id": n.ID, "userId": n.UserID, "kind": n.Kind, "taskId": n.TaskID, "titleKey": n.TitleKey,
			"params": n.Params, "url": n.URL, "occurrenceKey": n.OccurrenceKey},
		map[string]any{"id": to.ID, "locale": to.Locale},
		request,
	}})
	out := make([]core.DeliveryOutcome, len(outcomes))
	for i, o := range outcomes {
		out[i] = core.DeliveryOutcome(o)
	}
	return out, err
}

type remoteAdapter struct {
	Kind            string   `json:"kind"`
	Capabilities    []string `json:"capabilities"`
	Validate        bool     `json:"validate"`
	CheckReferences bool     `json:"checkReferences"`
	Operations      []string `json:"operations"`
}

type remoteError struct {
	// Code is nil for an error that is no IntegrationError.
	Code    *string `json:"code"`
	Message string  `json:"message"`
	Field   string  `json:"field"`
}

func (e *remoteError) err() error {
	switch {
	case e == nil:
		return nil
	case e.Code == nil:
		return errors.New(e.Message)
	}
	return &core.IntegrationError{Code: *e.Code, Message: e.Message, Field: e.Field}
}

// outcome asks the test process for what something it runs answered or failed with.
func outcome[T any](ctx context.Context, path string, args map[string]any) (T, error) {
	var out struct {
		Result T            `json:"result"`
		Error  *remoteError `json:"error"`
	}
	err := ask(ctx, path, args, &out)
	if err == nil {
		err = out.Error.err()
	}
	return out.Result, err
}

// call runs one method of the adapter in the test process.
func call[T any](ctx context.Context, kind, method string, args map[string]any) (T, error) {
	args["kind"], args["method"] = kind, method
	return outcome[T](ctx, "/integration", args)
}

func resolved(c core.ResolvedConnection) map[string]any {
	return map[string]any{"id": c.ID, "kind": c.Kind, "userId": c.UserID, "baseUrl": c.BaseURL, "token": c.Token,
		"allowInsecureTls": c.AllowInsecureTLS, "allowLoopback": c.AllowLoopback, "config": c.Config}
}

func (a remoteAdapter) proxy() core.Integration {
	out := core.Integration{Kind: a.Kind, Capabilities: a.Capabilities, Operations: map[string]core.IntegrationOperation{}}
	out.Test = func(ctx context.Context, connection core.ResolvedConnection) core.ConnectionTestResult {
		result, err := call[struct {
			OK    bool           `json:"ok"`
			Error *remoteError   `json:"error"`
			Info  map[string]any `json:"info"`
		}](ctx, a.Kind, "test", map[string]any{"connection": resolved(connection)})
		if err == nil && result.Error != nil {
			err = result.Error.err()
		}
		var failure *core.IntegrationError
		if err != nil && !errors.As(err, &failure) {
			failure = &core.IntegrationError{Code: "unknown", Message: err.Error()}
		}
		return core.ConnectionTestResult{OK: result.OK, Error: failure, Info: result.Info}
	}
	if a.Validate {
		out.Validate = func(baseURL string, config map[string]any) (string, map[string]any, error) {
			result, err := call[struct {
				BaseURL string         `json:"baseUrl"`
				Config  map[string]any `json:"config"`
			}](context.Background(), a.Kind, "validate", map[string]any{"baseUrl": baseURL, "config": config})
			return result.BaseURL, result.Config, err
		}
	}
	if a.CheckReferences {
		out.CheckReferences = func(c *app.Ctx, config map[string]any) error {
			_, err := call[any](context.Background(), a.Kind, "checkReferences", map[string]any{"config": config, "now": c.Now})
			return err
		}
	}
	for _, name := range a.Operations {
		out.Operations[name] = func(ctx context.Context, c *app.Ctx, connection core.ResolvedConnection, query map[string]string) (any, error) {
			result, err := call[jsontext.Value](ctx, a.Kind, "operation",
				map[string]any{"name": name, "connection": resolved(connection), "query": query, "now": c.Now})
			if err != nil || name != "areas" {
				return result, err
			}
			// The core reads areas, so they become what a Go adapter would answer; anything else stays what it is.
			var areas struct {
				Items []contract.ProviderArea `json:"items"`
			}
			if json.Unmarshal(result, &areas) != nil || slices.ContainsFunc(areas.Items, func(a contract.ProviderArea) bool { return a.ID == "" }) {
				return result, nil
			}
			return areas.Items, nil
		}
	}
	return out
}
