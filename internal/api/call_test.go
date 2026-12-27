package api

import "testing"

func TestReadSettingsOrigin(t *testing.T) {
	for raw, want := range map[string]string{
		"":                                 "",
		"https://hauswart.example.org":     "https://hauswart.example.org",
		"https://Hauswart.Example.org/":    "https://hauswart.example.org",
		"https://hauswart.example.org:443": "https://hauswart.example.org",
		"http://hauswart.example.org:80":   "http://hauswart.example.org",
		"http://192.0.2.10:3000":           "http://192.0.2.10:3000",
		"http://[2001:DB8::1]:3000":        "http://[2001:db8::1]:3000",
		// Browsers send the name as punycode.
		"https://bücher.example.org:8443": "https://xn--bcher-kva.example.org:8443",
	} {
		t.Setenv("ORIGIN", raw)
		if s, err := ReadSettings(); err != nil || s.Origin != want {
			t.Errorf("%q: %v %v, wanted %q", raw, s, err, want)
		}
	}
	for _, raw := range []string{"hauswart.example.org", "ftp://example.org", "https://example.org/app", "https://a@example.org", "https://example.org?x", "https://"} {
		t.Setenv("ORIGIN", raw)
		if s, err := ReadSettings(); err == nil {
			t.Errorf("%q: %v", raw, s)
		}
	}
}
