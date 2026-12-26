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

// What only the test process can answer is asked there (src/lib/testing/go-server.ts): the names of `setHostResolver`,
// the adapters a test registered, and every log line goes there so that a test sees it on its console.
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

// followFinance registers the finance providers of the test process: each sync runs there.
func followFinance(header string) error {
	var kinds []string
	if err := json.Unmarshal([]byte(header), &kinds); err != nil {
		return err
	}
	for _, kind := range contract.IntegrationKinds {
		remove := core.FinanceProviders.Register(kind, core.FinanceProvider{Kind: kind,
			Sync: func(ctx context.Context, c *app.Ctx, connection row.Connection) (core.FinanceSyncResult, error) {
				result, err := call[struct {
					OK    bool             `json:"ok"`
					Error *remoteError     `json:"error"`
					Stats map[string]int64 `json:"stats"`
				}](ctx, kind, "financeSync", map[string]any{"connectionId": connection.ID, "now": c.Now})
				out := core.FinanceSyncResult{OK: result.OK, Stats: result.Stats}
				if e := result.Error; e != nil && e.Code != nil {
					out.Error = &core.IntegrationError{Code: *e.Code, Message: e.Message}
				}
				return out, err
			}})
		if !slices.Contains(kinds, kind) {
			remove()
		}
	}
	return nil
}

var remoteChannels = struct {
	sync.Mutex
	remove map[string]func()
}{remove: map[string]func(){}}

// followChannels registers the notification channels the test process has at the moment: each delivery runs there.
func followChannels(header string) error {
	var names []string
	if header != "" {
		if err := json.Unmarshal([]byte(header), &names); err != nil {
			return err
		}
	}
	remoteChannels.Lock()
	defer remoteChannels.Unlock()
	for name, remove := range remoteChannels.remove {
		if !slices.Contains(names, name) {
			remove()
			delete(remoteChannels.remove, name)
		}
	}
	for _, name := range names {
		remoteChannels.remove[name] = core.NotificationChannels.Register(name, remoteChannel(name))
	}
	return nil
}

// remoteChannel is the notification channel of a name in the test process.
type remoteChannel string

func (k remoteChannel) Deliver(ctx context.Context, _ *app.Ctx, n core.DeliverableNotification, to core.Recipient,
	actions []core.ChannelAction, targets []string,
) ([]core.DeliveryOutcome, error) {
	buttons := []map[string]string{}
	for _, a := range actions {
		buttons = append(buttons, map[string]string{"id": a.ID, "kind": a.Kind})
	}
	args := map[string]any{"name": string(k), "actions": buttons, "recipient": map[string]string{"id": to.ID, "locale": to.Locale},
		"notification": map[string]any{"id": n.ID, "userId": n.UserID, "kind": n.Kind, "taskId": n.TaskID, "titleKey": n.TitleKey,
			"params": n.Params, "url": n.URL, "createdAt": int64(n.CreatedAt), "occurrenceKey": n.OccurrenceKey}}
	// Without targets the channel serves all; an empty list would mean none.
	if targets != nil {
		args["targets"] = targets
	}
	sent, err := outcome[[]struct {
		Status string `json:"status"`
		Target string `json:"target"`
		Error  string `json:"error"`
	}](ctx, "/channel", args)
	out := make([]core.DeliveryOutcome, len(sent))
	for i, o := range sent {
		out[i] = core.DeliveryOutcome{Status: o.Status, Target: o.Target, Error: o.Error}
	}
	return out, err
}

// follow takes over, from the headers of a request, the host policy and the adapters the test has at that moment.
func follow(r *http.Request) error {
	if lenient := r.Header.Get("X-Test-Lenient-Hosts"); lenient != "" {
		var resolver netguard.Resolver
		if r.Header.Get("X-Test-Resolver") != "" {
			resolver = resolve
		}
		netguard.SetTestPolicy(lenient == "true", resolver)
	}
	if header := r.Header.Get("X-Test-Finance-Providers"); header != "" {
		if err := followFinance(header); err != nil {
			return err
		}
	}
	if err := followChannels(r.Header.Get("X-Test-Channels")); err != nil {
		return err
	}
	header := r.Header.Get("X-Test-Integrations")
	if header == "" {
		return nil
	}
	if err := followCalendars(r.Header.Get("X-Test-Calendars")); err != nil {
		return err
	}
	var listed []remoteAdapter
	if err := json.Unmarshal([]byte(header), &listed); err != nil {
		return err
	}
	for _, kind := range contract.IntegrationKinds {
		i := slices.IndexFunc(listed, func(a remoteAdapter) bool { return a.Kind == kind })
		if kind == paperless.Kind && holdDocuments(i >= 0 && slices.Contains(listed[i].Capabilities, "documents")) {
			continue
		}
		if i >= 0 {
			core.Integrations.Register(kind, listed[i].proxy())
		} else {
			core.Integrations.Register(kind, core.Integration{})()
		}
	}
	return nil
}

var documentAdapter struct {
	sync.Mutex
	remove func()
}

// holdDocuments registers or withdraws the Go adapter and says whether it is registered. An adapter that holds documents
// cannot be asked file by file over the hooks: the Go one runs instead, against the fake server of the test.
func holdDocuments(wanted bool) bool {
	documentAdapter.Lock()
	defer documentAdapter.Unlock()
	if wanted && documentAdapter.remove == nil {
		documentAdapter.remove = paperless.Register()
	} else if !wanted && documentAdapter.remove != nil {
		documentAdapter.remove()
		documentAdapter.remove = nil
	}
	return wanted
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
