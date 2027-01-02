package mcp

import (
	"compress/gzip"
	"encoding/json/v2"
	"io"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// The files in testdata hold what the TypeScript server answered: the handshake and tools/list per scope set, the
// replies of the transport to odd messages, and the input error of every tool for arguments of the wrong kind.

func recorded(t *testing.T, name string) []byte {
	t.Helper()
	f, err := os.Open("testdata/" + name + ".json.gz")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(z)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

var allScopes = []string{"read", "write", "docs:write", "costs:write", "ha:action", "admin"}

// server answers every API call with the refusal "no api".
func server(t *testing.T, scopes []string) *Server {
	t.Helper()
	srv, err := New(Options{
		Do: func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 500, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"internal","message":"no api"}}`))}, nil
		},
		URL:       "http://localhost",
		Me:        contract.User{ID: "u1", Username: "anna", Role: "admin"},
		Scopes:    scopes,
		Household: contract.Household{Timezone: "Europe/Zurich", Currency: "CHF"},
		Version:   "0.0.0-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	return srv
}

func decoded(t *testing.T, raw []byte) any {
	t.Helper()
	var v any
	if len(raw) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return v
}

func post(t *testing.T, srv *Server, header map[string]string, body string) (int, any) {
	t.Helper()
	h := http.Header{"Accept": {"application/json, text/event-stream"}}
	for k, v := range header {
		h.Set(k, v)
	}
	status, answer, refusal := srv.Post(t.Context(), h, []byte(body))
	if refusal != "" {
		return status, refusal
	}
	return status, decoded(t, answer)
}

// sinceRecorded are the tools that are newer than the recorded lists, changedSince the ones with other arguments or another description than then;
// tests/mcp/server.test.ts names every tool.
var sinceRecorded, changedSince = []string{"list_activity", "get_cost_forecast", "decide_cost_forecast"},
	[]string{"create_task", "update_task", "create_asset", "update_asset", "complete_task"}

func TestToolList(t *testing.T) {
	var sets map[string]struct {
		Scopes     []string       `json:"scopes"`
		Initialize map[string]any `json:"initialize"`
		List       struct {
			Tools []map[string]any `json:"tools"`
		} `json:"list"`
	}
	if err := json.Unmarshal(recorded(t, "tools"), &sets); err != nil {
		t.Fatal(err)
	}
	for name, want := range sets {
		srv := server(t, want.Scopes)
		if got := srv.instructions(); got != want.Initialize["instructions"] {
			t.Errorf("%s: instructions differ:\n%s", name, got)
		}
		_, body := post(t, srv, nil, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
		list := body.(map[string]any)["result"].(map[string]any)["tools"].([]any)
		byName := map[string]any{}
		var names, wanted []string
		for _, tool := range list {
			n := tool.(map[string]any)["name"].(string)
			if !slices.Contains(sinceRecorded, n) {
				names = append(names, n)
			}
			byName[n] = tool
		}
		for _, tool := range want.List.Tools {
			n := tool["name"].(string)
			wanted = append(wanted, n)
			got, ok := byName[n].(map[string]any)
			if !ok {
				continue
			}
			for key, v := range tool {
				if !reflect.DeepEqual(got[key], v) && !slices.Contains(changedSince, n) {
					a, _ := json.Marshal(got[key], json.Deterministic(true))
					b, _ := json.Marshal(v, json.Deterministic(true))
					t.Errorf("%s: %s: %s differs\n got %s\nwant %s", name, n, key, a, b)
				}
			}
			if len(got) != len(tool) {
				t.Errorf("%s: %s has other members", name, n)
			}
		}
		if !slices.Equal(names, wanted) {
			missing := slices.DeleteFunc(slices.Clone(wanted), func(n string) bool { return slices.Contains(names, n) })
			t.Errorf("%s: %d tools, want %d; missing %v\n got %v", name, len(names), len(wanted), missing, names)
		}
	}
}

func TestInputs(t *testing.T) {
	v, err := schema.ParseJSON(recorded(t, "inputs"))
	if err != nil {
		t.Fatal(err)
	}
	failures, unknown := map[string]int{}, 0
	for _, item := range v.([]any) {
		c := item.(*schema.Obj)
		name := c.Get("name").(string)
		i := slices.IndexFunc(catalogue, func(t *tool) bool { return t.name == name })
		if i < 0 {
			unknown++
			continue
		}
		args, _ := c.Get("args").(*schema.Obj)
		want, _ := c.Get("error").(string)
		got := ""
		if _, issues := object(catalogue[i].input).s.Parse(args); len(issues) > 0 {
			got = "MCP error -32602: Input validation error: Invalid arguments for tool " + name + ": " + describeIssues(issues)
		}
		if got != want {
			if failures[name]++; failures[name] <= 2 {
				raw, _ := json.Marshal(args)
				t.Errorf("%s %.200s\n got %q\nwant %q", name, raw, got, want)
			}
		}
	}
	for name, n := range failures {
		t.Errorf("%s: %d cases differ", name, n)
	}
	if unknown > 0 {
		t.Errorf("%d cases of tools that do not exist", unknown)
	}
}

func TestProtocol(t *testing.T) {
	var cases []struct {
		Message any               `json:"message"`
		Headers map[string]string `json:"headers"`
		Status  int               `json:"status"`
		Body    any               `json:"body"`
	}
	if err := json.Unmarshal(recorded(t, "protocol"), &cases); err != nil {
		t.Fatal(err)
	}
	srv := server(t, allScopes)
	for _, c := range cases {
		body, ok := c.Message.(string)
		if !ok {
			raw, err := json.Marshal(c.Message)
			if err != nil {
				t.Fatal(err)
			}
			body = string(raw)
		}
		status, got := post(t, srv, c.Headers, body)
		want := c.Body
		if m, ok := want.(map[string]any); ok && m["id"] == nil {
			want = m["error"].(map[string]any)["message"]
		}
		// The list is compared by TestToolList.
		if strings.Contains(body, "tools/list") && !strings.Contains(body, `"cursor":5`) {
			want, got = nil, nil
		}
		if status != c.Status || !reflect.DeepEqual(got, want) {
			a, _ := json.Marshal(got)
			b, _ := json.Marshal(want)
			t.Errorf("%.150s %v\n got %d %.300s\nwant %d %.300s", body, c.Headers, status, a, c.Status, b)
		}
	}
	t.Logf("%d messages", len(cases))
}
