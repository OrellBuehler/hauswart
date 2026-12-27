package web

import (
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

const testShell = `<!doctype html><html lang="de"><head><script>a()</script><link href="/_app/immutable/assets/0.css" rel="stylesheet">
</head><body><script>b()</script></body></html>`

func zip(t *testing.T, text string) *fstest.MapFile {
	b, err := compress([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	return &fstest.MapFile{Data: b}
}

func testServer(t *testing.T, files fstest.MapFS) *Server {
	t.Helper()
	database := golden.NewDB(t)
	before := db.SetCurrent(database)
	t.Cleanup(func() { db.SetCurrent(before) })
	t.Setenv("ORIGIN", "http://localhost")
	settings, err := api.ReadSettings()
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(settings)
	if err != nil {
		t.Fatal(err)
	}
	if s.app, err = loadApp(files); err != nil {
		t.Fatal(err)
	}
	return s
}

func built(t *testing.T) fstest.MapFS {
	return fstest.MapFS{
		"index.html.gz":                 zip(t, testShell),
		"offline/de.html.gz":            zip(t, "Keine Verbindung"),
		"offline/en.html.gz":            zip(t, "No connection"),
		"service-worker.js.gz":          zip(t, "/* worker */"),
		"_app/immutable/entry/a.js.gz":  zip(t, "a()"),
		"_app/immutable/assets/f.woff2": {Data: []byte("font")},
		".gitkeep":                      {},
	}
}

func ask(s *Server, path string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "http://localhost"+path, nil)
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

func addUser(t *testing.T) row.User {
	t.Helper()
	user, err := db.Insert[row.User](db.Current().Session(), db.Set{"username": "ada", "password_hash": "x"})
	if err != nil {
		t.Fatal(err)
	}
	return user
}

func TestFilesOfTheApp(t *testing.T) {
	s := testServer(t, built(t))
	addUser(t)
	for _, c := range []struct{ path, accept, body, mime, cache, encoding string }{
		{"/_app/immutable/entry/a.js", "", "a()", "text/javascript; charset=utf-8", immutable, ""},
		{"/_app/immutable/entry/a.js", "br, gzip", "", "text/javascript; charset=utf-8", immutable, "gzip"},
		{"/_app/immutable/entry/a.js", "gzip;q=0", "a()", "text/javascript; charset=utf-8", immutable, ""},
		{"/_app/immutable/assets/f.woff2", "gzip", "font", "font/woff2", immutable, ""},
		{"/sw.js", "", "/* worker */", "text/javascript; charset=utf-8", noCache, ""},
		{"/offline", "", "Keine Verbindung", htmlType, noCache, ""},
	} {
		w := ask(s, c.path, "Accept-Encoding", c.accept)
		h := w.Header()
		if w.Code != 200 || h.Get("Content-Type") != c.mime || h.Get("Cache-Control") != c.cache || h.Get("Content-Encoding") != c.encoding ||
			c.body != "" && w.Body.String() != c.body || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Set-Cookie") != "" {
			t.Errorf("%s (%s): %d %v %q", c.path, c.accept, w.Code, h, w.Body)
		}
		for _, tag := range []string{h.Get("ETag"), "W/" + h.Get("ETag"), `"other", ` + h.Get("ETag"), "*"} {
			if again := ask(s, c.path, "If-None-Match", tag); again.Code != http.StatusNotModified || again.Body.Len() > 0 {
				t.Errorf("%s with %s: %d", c.path, tag, again.Code)
			}
		}
		if again := ask(s, c.path, "If-None-Match", `"0123"`); again.Code != 200 {
			t.Errorf("%s with another tag: %d", c.path, again.Code)
		}
	}
	if w := ask(s, "/_app/immutable/entry/gone.js"); w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("a file of another release: %d %v", w.Code, w.Header())
	}
	if w := ask(s, "/offline", "Accept-Language", "en-GB,en;q=0.9,de;q=0.8"); w.Body.String() != "No connection" {
		t.Errorf("offline in English: %q", w.Body)
	}
}

func TestPages(t *testing.T) {
	s := testServer(t, built(t))
	location := func(path string) string { return ask(s, path).Header().Get("Location") }
	if to := location("/tasks"); to != "/setup" {
		t.Errorf("a page before the setup: %q", to)
	}
	if to := location("/login"); to != "/setup" {
		t.Errorf("the login before the setup: %q", to)
	}
	user := addUser(t)
	if to := location("/tasks?a=1&b=ä"); to != "/login?redirectTo=%2Ftasks%3Fa%3D1%26b%3D%C3%A4" && to != "/login?redirectTo=%2Ftasks%3Fa%3D1%26b%3Dä" {
		t.Errorf("a page without a session: %q", to)
	}
	w := ask(s, "/login", "Cookie", "PARAGLIDE_LOCALE=en")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `<html lang="en">`) || w.Header().Get("Cache-Control") != noCache {
		t.Errorf("%d %v %s", w.Code, w.Header(), w.Body)
	}
	for from, want := range map[string]string{"/tasks/": "/tasks", "/api/v1/health/": "/api/v1/health", "/api/health/?a=1": "/api/health?a=1", "/g/x/": "/g/x"} {
		if w := ask(s, from); w.Code != http.StatusPermanentRedirect || w.Header().Get("Location") != want {
			t.Errorf("%s: %d %q", from, w.Code, w.Header().Get("Location"))
		}
	}
	if w := ask(s, "/setup"); w.Code != 200 {
		t.Errorf("the setup, which the app leaves by itself: %d", w.Code)
	}
	token, _, err := auth.CreateSession(db.Current().Session(), user.ID, app.Background().Now)
	if err != nil {
		t.Fatal(err)
	}
	session := contract.SessionCookie + "=" + token
	for path, want := range map[string]int{"/tasks": 200, "/nowhere": 200, "/login": 303, "/setup": 303, "/favicon.ico": 404, "/docs/a.txt": 404} {
		w := ask(s, path, "Cookie", session)
		if w.Code != want || want == 303 && w.Header().Get("Location") != "/" {
			t.Errorf("%s when signed in: %d %q", path, w.Code, w.Header().Get("Location"))
		}
	}
	csp := w.Header().Get("Content-Security-Policy")
	if strings.Count(csp, "'sha256-") != 2 || strings.Contains(csp, "script-src 'self' 'unsafe-inline'") || !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Error(csp)
	}
	if s.app.styles != `<link href="/_app/immutable/assets/0.css" rel="stylesheet">` {
		t.Error(s.app.styles)
	}
	r := httptest.NewRequest(http.MethodPost, "http://localhost/login", nil)
	r.Header.Set("Origin", "http://localhost")
	w = httptest.NewRecorder()
	if s.ServeHTTP(w, r); w.Code != http.StatusMethodNotAllowed {
		t.Errorf("a form posted to a page: %d", w.Code)
	}
}

func TestWithoutTheApp(t *testing.T) {
	s := testServer(t, fstest.MapFS{".gitkeep": {}})
	addUser(t)
	for _, path := range []string{"/login", "/sw.js", "/offline"} {
		if w := ask(s, path); w.Code != 404 {
			t.Errorf("%s: %d", path, w.Code)
		}
	}
}

func TestSafeRedirect(t *testing.T) {
	for to, want := range map[string]string{
		"/tasks?a=1#b": "/tasks?a=1#b", "": "/", "tasks": "/", "https://evil.example": "/", "//evil.example": "/", `/\evil.example`: "/",
		"/a\nb": "/", `/a\b`: "/", "/%zz": "/",
	} {
		if got := safeRedirect(to); got != want {
			t.Errorf("%q: %q, wanted %q", to, got, want)
		}
	}
}

func TestManifest(t *testing.T) {
	s := testServer(t, built(t))
	addUser(t)
	read := func(language string) map[string]any {
		w := ask(s, "/manifest.webmanifest", "Accept-Language", language)
		h := w.Header()
		if w.Code != 200 || h.Get("Content-Type") != "application/manifest+json" || h.Get("Cache-Control") != "public, max-age=3600" ||
			h.Get("Vary") != "Accept-Language" || h.Get("X-Frame-Options") != "DENY" {
			t.Errorf("%d %v", w.Code, h)
		}
		m := map[string]any{}
		if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	names := func(m map[string]any) (out []string) {
		for _, s := range m["shortcuts"].([]any) {
			out = append(out, s.(map[string]any)["name"].(string)+" "+s.(map[string]any)["url"].(string))
		}
		return out
	}
	de, en := read(""), read("en")
	if de["lang"] != "de" || de["description"] != "Wohnungsverwaltung für den eigenen Haushalt" || en["lang"] != "en" ||
		en["description"] != "Apartment management for your own household" || de["start_url"] != "/" || de["display"] != "standalone" {
		t.Errorf("%v\n%v", de, en)
	}
	if got := strings.Join(names(de), ", "); got != "Ausgabe erfassen /costs/quick, Beleg einreichen /costs/quick?mode=receipt, "+
		"Neue Aufgabe /tasks/new, Mangel erfassen /defects/new, Notfall /emergency, Suche /search" {
		t.Error(got)
	}
	for _, icon := range de["icons"].([]any) {
		src := icon.(map[string]any)["src"].(string)
		if _, err := os.Stat("../../static" + src); err != nil {
			t.Error(err)
		}
	}
}
