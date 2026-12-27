package mcp

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

// answering is an API that answers every call with one status and body, or with no answer at all.
func answering(status int, body string) Do {
	return func(*http.Request) (*http.Response, error) {
		if status == 0 {
			return nil, errors.New("connection refused")
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	}
}

func TestConnectExplainsWhyItCannot(t *testing.T) {
	for _, c := range []struct {
		status     int
		body, want string
	}{
		{401, `{"error":{"code":"unauthenticated","message":"m"}}`, "rejected the token (401)"},
		{401, `{"error":{"code":"setup_required","message":"m"}}`, "has not been set up yet"},
		{403, `{"error":{"code":"forbidden","message":"m"}}`, noRead},
		{429, `{"error":{"code":"rate_limited","message":"m"}}`, "rate limiting"},
		{500, `{"error":{"code":"internal","message":"Broken"}}`, "hauswart answered 500 internal: Broken"},
		{0, "", "Could not reach http://hauswart.example.org: connection refused"},
	} {
		_, err := Connect(t.Context(), Options{Do: answering(c.status, c.body), URL: "http://hauswart.example.org", Token: "hw_secret-value"})
		if err == nil || !strings.Contains(err.Error(), c.want) || strings.Contains(err.Error(), "hw_secret-value") {
			t.Errorf("%d %s: got %v, want %q and no token", c.status, c.body, err, c.want)
		}
	}
}

func TestServeAnswersLineByLine(t *testing.T) {
	in := strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}
not json
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":"two","method":"nothing"}
`)
	var out strings.Builder
	if err := server(t, allScopes).Serve(t.Context(), in, &out); err != nil {
		t.Fatal(err)
	}
	// Requests run side by side, so the order of the answers is not fixed.
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 || !strings.Contains(out.String(), `"id":1,"result":{}`) || !strings.Contains(out.String(), "Method not found") {
		t.Errorf("answers:\n%s", out.String())
	}
}

func TestConfigProblemsAreNamed(t *testing.T) {
	for _, c := range []struct {
		env  map[string]string
		want []string
	}{
		{map[string]string{}, []string{"HAUSWART_URL: is not set; HAUSWART_TOKEN: is not set", "Settings > API tokens"}},
		{map[string]string{"HAUSWART_URL": "ftp://example.org", "HAUSWART_TOKEN": "hw_secret"}, []string{"HAUSWART_URL"}},
		{map[string]string{"HAUSWART_URL": "http://localhost", "HAUSWART_TOKEN": "  "}, []string{"HAUSWART_TOKEN: must not be empty"}},
	} {
		_, _, err := loadConfig(func(name string) (string, bool) {
			v, set := c.env[name]
			return v, set
		})
		for _, part := range c.want {
			if err == nil || !strings.Contains(err.Error(), part) || strings.Contains(err.Error(), "hw_secret") {
				t.Errorf("%v: %v has to say %q and no token", c.env, err, part)
			}
		}
	}
}
