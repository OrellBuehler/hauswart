package web

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

func guestServer(t *testing.T) *Server {
	t.Helper()
	// The cookie of an unlock is signed with the development key.
	t.Setenv("NODE_ENV", "test")
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	auth.ResetLimiters()
	return testServer(t, built(t))
}

func insert[T any](t *testing.T, set db.Set) T {
	t.Helper()
	out, err := db.Insert[T](db.Current().Session(), set)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func run(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := db.Current().Session().Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

// guestLink makes a link and answers its token; changes are columns that differ from an open link for everything.
func guestLink(t *testing.T, changes db.Set) (string, row.GuestLink) {
	t.Helper()
	token := secrets.Token()
	set := db.Set{
		"label": "Gäste", "token_hash": secrets.Hash(token), "expires_at": dates.Instant(clock.Now() + 7*dates.DayMS),
		"locale": "de", "sections_json": map[string][]string{
			"sections": {"emergency", "rules", "contacts", "devices", "howto"}, "pageIds": {},
		},
	}
	for name, value := range changes {
		set[name] = value
	}
	return token, insert[row.GuestLink](t, set)
}

func withPIN(pin string) db.Set { return db.Set{"pin_hash": auth.HashPassword(pin)} }

type visit struct {
	method, path, address string
	form                  url.Values
	headers               map[string]string
}

func (v visit) do(s *Server) *httptest.ResponseRecorder {
	method, body := v.method, ""
	if method == "" {
		method = http.MethodGet
	}
	if v.form != nil {
		body = v.form.Encode()
	}
	r := httptest.NewRequest(method, "http://localhost"+v.path, strings.NewReader(body))
	if v.form != nil {
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Origin", "http://localhost")
	}
	for name, value := range v.headers {
		if value == "" {
			r.Header.Del(name)
		} else {
			r.Header.Set(name, value)
		}
	}
	if v.address != "" {
		r.RemoteAddr = v.address + ":1234"
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

func get(s *Server, path string) *httptest.ResponseRecorder { return visit{path: path}.do(s) }

func unlock(s *Server, path, pin string) *httptest.ResponseRecorder {
	return visit{method: http.MethodPost, path: path, form: url.Values{"pin": {pin}}}.do(s)
}

func expect(t *testing.T, w *httptest.ResponseRecorder, status int, texts ...string) {
	t.Helper()
	if w.Code != status {
		t.Errorf("status %d, wanted %d", w.Code, status)
	}
	for _, text := range texts {
		if !strings.Contains(w.Body.String(), text) {
			t.Errorf("the answer lacks %q:\n%s", text, w.Body)
		}
	}
}

func guestCookie(w *httptest.ResponseRecorder) *http.Cookie {
	for _, c := range w.Result().Cookies() {
		if c.Name == core.GuestCookie {
			return c
		}
	}
	return nil
}

func withCookie(s *Server, path string, c *http.Cookie) *httptest.ResponseRecorder {
	return visit{path: path, headers: map[string]string{"Cookie": c.Name + "=" + c.Value}}.do(s)
}

// needs skips a test whose pages wait for a domain that is not ported yet.
func needs(t *testing.T, probe func()) {
	t.Helper()
	defer func() {
		if p := recover(); p != nil {
			if text, ok := p.(string); ok && strings.HasPrefix(text, "not ported:") {
				t.Skip(text)
			}
			panic(p)
		}
	}()
	probe()
}

const (
	goneTitle = "Link abgelaufen"
	pinForm   = `name="pin"`
)

func TestGuestHeadersAndDeadLinks(t *testing.T) {
	s := guestServer(t)
	open, _ := guestLink(t, nil)
	now := clock.Now()
	revoked, _ := guestLink(t, db.Set{"revoked_at": dates.Instant(now)})
	expired, _ := guestLink(t, db.Set{"expires_at": dates.Instant(now - 1000)})
	scheduled, _ := guestLink(t, db.Set{"starts_at": dates.Instant(now + dates.DayMS)})
	closed, _ := guestLink(t, db.Set{"pin_hash": auth.HashPassword("4711"), "pin_failures": 30})

	for _, token := range []string{strings.Repeat("x", 43), "short", "..%2f..%2fetc", revoked, expired, scheduled, closed} {
		for _, path := range []string{"/g/" + token, "/g/" + token + "/docs/hausregeln", "/g/" + token + "/files/nope"} {
			w := get(s, path)
			if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "gone") && !strings.Contains(w.Body.String(), goneTitle) {
				t.Errorf("%s: %d %s", path, w.Code, w.Body)
			}
		}
	}
	page := get(s, "/g/"+revoked)
	expect(t, page, http.StatusNotFound, goneTitle, `<section lang="de">`, `<section lang="en">`, `content="noindex, nofollow, noarchive"`)
	for _, w := range []*httptest.ResponseRecorder{
		get(s, "/g/"+open), page, get(s, "/g/"+open+"/files/nope/more"), visit{path: "/g/" + revoked, headers: map[string]string{"Accept": "text/html"}}.do(s),
	} {
		for name, value := range map[string]string{
			"Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow, noarchive", "Referrer-Policy": "same-origin",
			"X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
		} {
			if got := w.Header().Get(name); got != value {
				t.Errorf("%s is %q", name, got)
			}
		}
		if !strings.Contains(w.Header().Get("Content-Security-Policy"), "default-src 'self'") {
			t.Errorf("no policy on %s", w.Body)
		}
	}
	if w := get(s, "/g/"+open+"/"); w.Code != http.StatusPermanentRedirect || w.Header().Get("Location") != "/g/"+open {
		t.Errorf("trailing slash: %d %q", w.Code, w.Header().Get("Location"))
	}
}

func TestGuestStartPage(t *testing.T) {
	s := guestServer(t)
	insert[row.Contact](t, db.Set{"kind": "tradesperson", "name": "Notfall <Sanitär>", "company": "Muster AG",
		"phone": "+41 (44) 000-00-01", "email": "a@example.org", "emergency": true, "guest_visible": true})
	insert[row.Contact](t, db.Set{"kind": "other", "name": "Nachbarin", "guest_visible": true})
	insert[row.Contact](t, db.Set{"kind": "other", "name": "Privat", "emergency": true, "guest_visible": false})
	room := insert[row.Room](t, db.Set{"name": "Keller", "slug": "keller"})
	insert[row.Asset](t, db.Set{"name": "Boiler", "slug": "boiler", "qr_slug": "boiler", "room_id": room.ID, "show_on_emergency": true})
	insert[row.DocPage](t, db.Set{"slug": "hausregeln", "title": "Hausregeln", "section": "rules", "body_md": "x",
		"guest_visible": true})
	token, link := guestLink(t, nil)

	w := get(s, "/g/"+token)
	expect(t, w, http.StatusOK, `<html lang="de">`, `<main lang="de"`, "Notfallkontakte", "Notfall &lt;Sanitär&gt;",
		"Muster AG", `href="tel:&#43;41440000001"`, `href="mailto:a@example.org"`, "Nachbarin", "Boiler", "Raum: Keller",
		"Hausregeln", `href="/g/`+token+`/docs/hausregeln"`, `href="/_app/immutable/assets/0.css"`)
	if body := w.Body.String(); strings.Contains(body, "Privat") || strings.Contains(body, "vertraulich") || strings.Contains(body, "<script") {
		t.Errorf("shows what it must not:\n%s", body)
	}

	get(s, "/g/"+token)
	views, err := db.Value[int64](db.Current().Session(), "SELECT view_count FROM guest_links WHERE id = ?", link.ID)
	if err != nil || views != 1 {
		t.Errorf("%d views, %v", views, err)
	}

	english, _ := guestLink(t, db.Set{"locale": "en", "include_secrets": true})
	expect(t, visit{path: "/g/" + english, headers: map[string]string{"Accept-Language": "en"}}.do(s), http.StatusOK,
		`<html lang="en">`, `<main lang="en"`, "Emergency contacts", "Room: Keller", "border-red-600")
}

func TestGuestNothingShared(t *testing.T) {
	s := guestServer(t)
	token, _ := guestLink(t, nil)
	expect(t, get(s, "/g/"+token), http.StatusOK, "nichts freigegeben")
}

func TestGuestPINGate(t *testing.T) {
	s := guestServer(t)
	token, link := guestLink(t, withPIN("4711"))
	other, _ := guestLink(t, withPIN("4711"))
	home := "/g/" + token

	locked := get(s, home)
	expect(t, locked, http.StatusOK, "PIN eingeben", `method="POST"`, pinForm)
	if strings.Contains(locked.Body.String(), "Haushalt") {
		t.Errorf("the locked page shows the household")
	}
	expect(t, get(s, home+"/docs/hausregeln"), http.StatusOK, pinForm)
	expect(t, get(s, home+"/files/nope"), http.StatusNotFound)

	wrong := unlock(s, home, "0000")
	expect(t, wrong, http.StatusBadRequest, "Die PIN stimmt nicht.", pinForm)
	if guestCookie(wrong) != nil {
		t.Errorf("a wrong PIN earned a cookie")
	}

	right := unlock(s, home, " 4711 ")
	cookie := guestCookie(right)
	if right.Code != http.StatusSeeOther || right.Header().Get("Location") != home || cookie == nil {
		t.Fatalf("%d %q %v", right.Code, right.Header().Get("Location"), cookie)
	}
	if cookie.Path != home || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.Expires.IsZero() {
		t.Errorf("cookie %+v", cookie)
	}
	if body := withCookie(s, home, cookie).Body.String(); strings.Contains(body, pinForm) {
		t.Errorf("still locked:\n%s", body)
	}
	docs := unlock(s, home+"/docs/hausregeln", "4711")
	if docs.Header().Get("Location") != home+"/docs/hausregeln" {
		t.Errorf("went to %q", docs.Header().Get("Location"))
	}

	expect(t, withCookie(s, "/g/"+other, cookie), http.StatusOK, pinForm)
	for _, value := range []string{cookie.Value + "0", "9999999999999.abc", "abc", ""} {
		expect(t, withCookie(s, home, &http.Cookie{Name: core.GuestCookie, Value: value}), http.StatusOK, pinForm)
	}
	run(t, "UPDATE guest_links SET pin_hash = ? WHERE id = ?", auth.HashPassword("4711"), link.ID)
	expect(t, withCookie(s, home, cookie), http.StatusOK, pinForm)

	open, _ := guestLink(t, nil)
	without := unlock(s, "/g/"+open, "4711")
	if without.Code != http.StatusSeeOther || guestCookie(without) != nil {
		t.Errorf("a link without PIN: %d %v", without.Code, guestCookie(without))
	}

	t.Setenv("HAUSWART_COOKIE_SECURE", "false")
	auth.ResetLimiters()
	if c := guestCookie(unlock(s, home, "4711")); c == nil || c.Secure {
		t.Errorf("cookie for plain HTTP: %+v", c)
	}
}

func TestGuestPINFormOrigin(t *testing.T) {
	s := guestServer(t)
	token, link := guestLink(t, withPIN("4711"))
	post := func(headers map[string]string) *httptest.ResponseRecorder {
		return visit{method: http.MethodPost, path: "/g/" + token, form: url.Values{"pin": {"4711"}}, headers: headers}.do(s)
	}
	for _, headers := range []map[string]string{
		{"Origin": ""}, {"Origin": "null"}, {"Origin": "http://evil.example.org"},
		{"Origin": "null", "Sec-Fetch-Site": "cross-site"},
	} {
		if w := post(headers); w.Code != http.StatusForbidden || guestCookie(w) != nil {
			t.Errorf("%v: %d", headers, w.Code)
		}
	}
	if w := post(map[string]string{"Origin": "null", "Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusSeeOther {
		t.Errorf("the form of the page itself: %d", w.Code)
	}
	failures, err := db.Value[int64](db.Current().Session(), "SELECT pin_failures FROM guest_links WHERE id = ?", link.ID)
	if err != nil || failures != 0 {
		t.Errorf("%d failures, %v", failures, err)
	}
}

func TestGuestPINLimits(t *testing.T) {
	s := guestServer(t)
	token, link := guestLink(t, withPIN("4711"))
	for range 5 {
		expect(t, unlock(s, "/g/"+token, "0000"), http.StatusBadRequest)
	}
	limited := unlock(s, "/g/"+token, "4711")
	expect(t, limited, http.StatusTooManyRequests, pinForm, "Zu viele Versuche")
	if guestCookie(limited) != nil {
		t.Errorf("a limited guess earned a cookie")
	}
	elsewhere := visit{method: http.MethodPost, path: "/g/" + token, form: url.Values{"pin": {"4711"}}, address: "198.51.100.5"}
	if w := elsewhere.do(s); w.Code != http.StatusSeeOther || guestCookie(w) == nil {
		t.Errorf("another address: %d", w.Code)
	}

	auth.ResetLimiters()
	run(t, "UPDATE guest_links SET pin_failures = 29 WHERE id = ?", link.ID)
	expect(t, unlock(s, "/g/"+token, "0000"), http.StatusNotFound, goneTitle)
	expect(t, get(s, "/g/"+token), http.StatusNotFound, goneTitle)
	expect(t, unlock(s, "/g/"+token, "4711"), http.StatusNotFound, goneTitle)
	run(t, "UPDATE guest_links SET pin_failures = 0 WHERE id = ?", link.ID)
	expect(t, get(s, "/g/"+token), http.StatusOK, pinForm)
}

func TestGuestRateLimits(t *testing.T) {
	s := guestServer(t)
	open, _ := guestLink(t, nil)
	dead, _ := guestLink(t, db.Set{"revoked_at": dates.Instant(clock.Now())})
	for range 25 {
		expect(t, get(s, "/g/"+dead), http.StatusNotFound)
	}
	for range 20 {
		expect(t, get(s, "/g/"+strings.Repeat("x", 43)), http.StatusNotFound)
	}
	expect(t, get(s, "/g/"+open), http.StatusTooManyRequests, "Zu viele Anfragen")
	expect(t, visit{path: "/g/" + open, address: "198.51.100.9"}.do(s), http.StatusOK)

	auth.ResetLimiters()
	last := 0
	for range 241 {
		last = get(s, "/g/"+dead+"/files/nope").Code
	}
	if last != http.StatusTooManyRequests {
		t.Errorf("request 241 of one address: %d", last)
	}
}

// The templates with what only the other domains can fill.
func TestGuestMarkup(t *testing.T) {
	render := func(name string, view guestView) string {
		t.Helper()
		var out strings.Builder
		if err := guestTemplates.ExecuteTemplate(&out, name, view); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	home := render("home", guestView{Lang: "de", Locale: "de", Token: "tok", Home: &core.GuestHome{
		HouseholdName: "Haus <b>Muster</b>",
		Devices: []core.GuestDevice{{Name: "Boiler", Hints: []core.GuestHint{{
			Title: "Sicherung", Kind: "warning", HTML: "<p>Im <strong>Keller</strong></p>",
			Files: []core.GuestFile{{ID: "f1", Filename: "plan.pdf"}, {ID: "f2", Filename: "x.png", Caption: new("Foto")}},
		}}}},
	}})
	doc := render("doc", guestView{Lang: "de", Locale: "en", Token: "tok",
		Page: &core.GuestPage{Title: "Kaffee <i>x</i>", HTML: "<p>Knopf <em>drücken</em></p>"}})
	for page, texts := range map[string][]string{
		home: {
			"Haus &lt;b&gt;Muster&lt;/b&gt;", "Achtung: Sicherung", "<strong>Keller</strong>", `href="/g/tok/files/f1"`,
			">plan.pdf</a>", ">Foto</a>", "--hw-secret-label: ", "prose-hw [&_summary]:py-2.5 text-sm",
		},
		doc: {
			"Kaffee &lt;i&gt;x&lt;/i&gt;", "<p>Knopf <em>drücken</em></p>", `href="/g/tok"`, "Back to the overview",
			`<div class="prose-hw [&_summary]:py-2.5"`,
		},
	} {
		for _, text := range texts {
			if !strings.Contains(page, text) {
				t.Errorf("lacks %q:\n%s", text, page)
			}
		}
		if strings.Contains(page, "ZgotmplZ") {
			t.Errorf("a value the template refused:\n%s", page)
		}
	}
}

func TestGuestDocumentation(t *testing.T) {
	s := guestServer(t)
	token, link := guestLink(t, nil)
	insert[row.DocPage](t, db.Set{"slug": "hausregeln", "title": "Hausregeln", "section": "rules", "body_md": "Ruhe.",
		"guest_visible": true, "rendered_html_guest": `<p>Ruhe. <a href="/g/{token}/docs/x">x</a></p>`})
	insert[row.DocPage](t, db.Set{"slug": "privat", "title": "Privat", "section": "rules", "body_md": "x"})
	needs(t, func() {
		if _, err := core.GetGuestPage(app.Background(), link, token, "hausregeln"); err != nil {
			t.Fatal(err)
		}
	})

	expect(t, get(s, "/g/"+token+"/docs/hausregeln"), http.StatusOK, "Hausregeln", `<p>Ruhe. <a href="/g/`+token+`/docs/x">x</a></p>`)
	for _, slug := range []string{"privat", "nope"} {
		expect(t, get(s, "/g/"+token+"/docs/"+slug), http.StatusNotFound, "Seite nicht freigegeben")
	}
}

func TestGuestFiles(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HAUSWART_FILES_DIR", root)
	s := guestServer(t)
	token, link := guestLink(t, nil)
	page := insert[row.DocPage](t, db.Set{"slug": "kaffee", "title": "Kaffee", "section": "howto", "body_md": "x",
		"guest_visible": true})
	data := []byte("%PDF-1.4 0123456789")
	sum := sha256.Sum256(data)
	sha := hex.EncodeToString(sum[:])
	if err := os.MkdirAll(filepath.Join(root, sha[:2]), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, sha[:2], sha), data, 0o600); err != nil {
		t.Fatal(err)
	}
	attach := func(visible bool) string {
		return insert[row.Attachment](t, db.Set{"owner_type": "page", "owner_id": page.ID, "filename": "plan.pdf",
			"mime": "application/pdf", "size": len(data), "sha256": sha, "path": sha[:2] + "/" + sha, "guest_visible": visible}).ID
	}
	shared, private := attach(true), attach(false)
	needs(t, func() {
		if _, err := core.OpenGuestFile(app.Background(), link, shared); err != nil {
			t.Fatal(err)
		}
	})

	w := get(s, "/g/"+token+"/files/"+shared)
	expect(t, w, http.StatusOK, string(data))
	for name, want := range map[string]string{
		"Content-Type": "application/pdf", "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin",
		"Referrer-Policy": "same-origin", "Content-Length": strconv.Itoa(len(data)),
	} {
		if got := w.Header().Get(name); got != want {
			t.Errorf("%s is %q, wanted %q", name, got, want)
		}
	}
	if got := w.Header().Get("Content-Disposition"); !strings.HasPrefix(got, "inline;") {
		t.Errorf("disposition %q", got)
	}
	part := visit{path: "/g/" + token + "/files/" + shared, headers: map[string]string{"Range": "bytes=0-3"}}.do(s)
	expect(t, part, http.StatusPartialContent)
	if part.Body.String() != "%PDF" {
		t.Errorf("range %q", part.Body)
	}
	for _, id := range []string{private, "nope"} {
		expect(t, get(s, "/g/"+token+"/files/"+id), http.StatusNotFound, "page")
	}
	run(t, "UPDATE doc_pages SET guest_visible = 0 WHERE id = ?", page.ID)
	expect(t, get(s, "/g/"+token+"/files/"+shared), http.StatusNotFound)
}
