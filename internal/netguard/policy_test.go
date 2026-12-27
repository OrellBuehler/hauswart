package netguard

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// policy sets the test policy for one test: a resolver that knows the names given, everything else does not resolve.
func policy(t *testing.T, lenient bool, names map[string][]string) {
	t.Helper()
	SetTestPolicy(lenient, func(_ context.Context, host string) ([]string, error) {
		if found, ok := names[host]; ok {
			return found, nil
		}
		return nil, errors.New("no such host")
	})
	t.Cleanup(func() { SetTestPolicy(false, nil) })
}

func TestResolvePublic(t *testing.T) {
	policy(t, false, map[string][]string{
		"public.example.org": {"2001:4860::1", "93.184.216.34", "93.184.216.34"},
		"inside.example.org": {"93.184.216.34", "192.168.1.20"},
		"empty.example.org":  {},
	})
	for address, want := range map[string]string{
		"https://public.example.org/a":    "",
		"https://inside.example.org/a":    "private via name",
		"https://192.168.1.20/a":          "private",
		"https://[::ffff:127.0.0.1]/":     "loopback",
		"http://localhost/":               "loopback",
		"http://a.localhost./":            "loopback",
		"http://169.254.169.254/":         "link_local",
		"http://metadata.google.internal": "metadata",
		"ftp://public.example.org/":       "scheme",
		"https://u:p@public.example.org":  "credentials",
		"https://public.example.org:8443": "port",
		"https://nowhere.example.org/":    "unresolved",
		"https://empty.example.org/":      "unresolved",
	} {
		u, ok := ParseURL(address)
		if !ok {
			t.Errorf("%s is no address", address)
			continue
		}
		target, err := ResolvePublic(t.Context(), u)
		got := ""
		var refused *PolicyError
		var unresolved *UnresolvedError
		switch {
		case errors.As(err, &refused):
			got = refused.Reason
			if refused.ViaName {
				got += " via name"
			}
		case errors.As(err, &unresolved):
			got = "unresolved"
		case err != nil:
			got = err.Error()
		}
		if got != want {
			t.Errorf("%s: %q, want %q", address, got, want)
		}
		if want == "" && len(target.Addresses) != 2 {
			t.Errorf("%s: addresses %v, want IPv4 first and each once", address, target.Addresses)
		}
	}
}

func TestAssertHostAllowed(t *testing.T) {
	policy(t, false, map[string][]string{"inside.example.org": {"192.168.1.20"}, "loop.example.org": {"127.0.0.2"}})
	for _, c := range []struct {
		address  string
		loopback bool
		refused  bool
	}{
		{"http://inside.example.org", false, false},
		{"http://nowhere.example.org", false, false},
		{"http://loop.example.org", false, true},
		{"http://loop.example.org", true, false},
		{"http://127.0.0.1:8000", false, true},
		{"http://2130706433/", false, true},
		{"http://[fe80::1]/", true, true},
		{"http://100.100.100.200/", true, true},
	} {
		if err := AssertHostAllowed(t.Context(), c.address, c.loopback); (err != nil) != c.refused {
			t.Errorf("%s with loopback %v: %v", c.address, c.loopback, err)
		}
	}
}

func TestFetchAndClient(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/file":
			w.Write(bytes.Repeat([]byte("x"), 100))
		case "/once":
			http.Redirect(w, r, "/file", http.StatusFound)
		case "/loop":
			http.Redirect(w, r, "/loop", http.StatusFound)
		case "/nowhere":
			w.WriteHeader(http.StatusFound)
		default:
			http.Error(w, "no", http.StatusNotFound)
		}
	}))
	defer server.Close()
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}

	policy(t, true, nil)
	get := func(path string, max int64) (int, string) {
		data, _, err := Fetch{MaxBytes: max}.Get(t.Context(), server.URL+path)
		var failed *FetchError
		if errors.As(err, &failed) {
			return len(data), failed.Code
		}
		if err != nil {
			t.Fatal(err)
		}
		return len(data), ""
	}
	for _, c := range []struct {
		path string
		max  int64
		code string
	}{
		{"/once", 100, ""},
		{"/file", 99, contract.FromURLErrorCodeTooLarge},
		{"/loop", 100, contract.FromURLErrorCodeTooManyRedirects},
		{"/nowhere", 100, contract.FromURLErrorCodeUpstreamStatus},
		{"/gone", 100, contract.FromURLErrorCodeUpstreamStatus},
	} {
		if _, code := get(c.path, c.max); code != c.code {
			t.Errorf("%s: %q, want %q", c.path, code, c.code)
		}
	}

	res, err := Client(false, false).Get(server.URL + "/once")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusFound {
		t.Errorf("a redirect was followed: %d", res.StatusCode)
	}

	// The strict policy and a member's connection do not reach this machine.
	policy(t, false, nil)
	if _, code := get("/file", 100); code != contract.FromURLErrorCodeBlockedHost {
		t.Errorf("fetched from %s: %q", base.Host, code)
	}
	var refused *PolicyError
	if _, err := Client(false, false).Get(server.URL + "/file"); !errors.As(err, &refused) {
		t.Errorf("a connection reached loopback: %v", err)
	}
	res, err = Client(true, false).Get(server.URL + "/file")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
}

// The certificate is checked against the name, not against the address that was connected to.
func TestCertificates(t *testing.T) {
	asked := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked++
		w.Write([]byte("ok"))
	}))
	defer server.Close()
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	// The certificate is for example.com. This process reads the trusted ones when it checks the first.
	trusted := filepath.Join(t.TempDir(), "ca.pem")
	pemOf := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	if err := os.WriteFile(trusted, pemOf, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SSL_CERT_FILE", trusted)
	policy(t, true, map[string][]string{"example.com": {"127.0.0.1"}, "example.org": {"127.0.0.1"}})
	_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	good, bad := "https://example.com:"+port, "https://example.org:"+port

	if data, _, err := (Fetch{MaxBytes: 100}).Get(t.Context(), good); err != nil || string(data) != "ok" {
		t.Errorf("%q, %v", data, err)
	}
	asked = 0
	var failed *FetchError
	if _, _, err := (Fetch{MaxBytes: 100}).Get(t.Context(), bad); !errors.As(err, &failed) || failed.Code != contract.FromURLErrorCodeUnreachable {
		t.Errorf("fetched with the certificate of another name: %v", err)
	}
	if _, err := Post(t.Context(), bad, http.Header{}, []byte("secret"), 5*time.Second); err == nil {
		t.Error("posted with the certificate of another name")
	}
	var wrongName x509.HostnameError
	if _, err := Client(true, false).Get(bad); !errors.As(err, &wrongName) {
		t.Errorf("a connection took the certificate of another name: %v", err)
	}
	if asked != 0 {
		t.Errorf("%d requests were sent", asked)
	}
	res, err := Client(true, true).Get(bad)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
}
