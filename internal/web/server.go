// Package web is the HTTP server: who gets past the front door, the API behind it, the web app and the public pages.
package web

import (
	"net/http"
	"net/url"
	"path"
	"runtime"
	"runtime/debug"
	"strings"

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// Server answers every request of the app.
type Server struct {
	settings *api.Settings
	api      *api.Router
	mux      *http.ServeMux
}

func New(settings *api.Settings) *Server {
	s := &Server{settings: settings, api: api.NewRouter(), mux: http.NewServeMux()}
	s.mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json;charset=utf-8")
		w.Write([]byte(`{"status":"ok"}`))
	})
	return s
}

var publicPaths = map[string]bool{
	"/login": true,
	"/setup": true,
	// Browsers fetch the manifest without credentials and the service worker before anybody is signed in; the offline page
	// is cached by the worker. None holds user data.
	"/manifest.webmanifest": true,
	"/sw.js":                true,
	"/offline":              true,
	"/api/health":           true,
	"/api/v1/health":        true,
	"/api/v1/openapi.json":  true,
	"/api/v1/setup":         true,
	"/api/v1/auth/login":    true,
	"/api/v1/auth/token":    true,
}

// isPublic: paths that anybody gets through to. The endpoints there still enforce their own auth mode.
func isPublic(p string) bool {
	return publicPaths[p] || strings.HasPrefix(p, "/api/public/") || strings.HasPrefix(p, "/g/")
}

func isAPI(p string) bool { return p == "/api" || strings.HasPrefix(p, "/api/") }

func isV1(p string) bool { return strings.HasPrefix(p, "/api/v1/") }

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	h.Set("Permissions-Policy", "camera=(self), geolocation=()")
	guest := strings.HasPrefix(r.URL.Path, "/g/")
	if guest {
		h.Set("X-Robots-Tag", "noindex, nofollow, noarchive")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("Cache-Control", "no-store")
	}
	defer func() {
		p := recover()
		if p == nil {
			return
		}
		if p == http.ErrAbortHandler {
			panic(p)
		}
		// Where it happened, and what when the program itself or the runtime said it: neither holds what a person wrote.
		message := ""
		switch p := p.(type) {
		case string:
			message = p
		case runtime.Error:
			message = p.Error()
		}
		logs.Warn("server.panic", "message", message, "stack", string(debug.Stack()))
		internalError(w, r)
	}()
	s.serve(w, r)
}

func internalError(w http.ResponseWriter, r *http.Request) {
	if isAPI(r.URL.Path) {
		api.WriteError(w, app.NewError(contract.ErrorCodeInternal, "Internal server error"))
		return
	}
	http.Error(w, "Internal Error", http.StatusInternalServerError)
}

func (s *Server) serve(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if crossSiteWrite(r, s.settings) {
		if isAPI(p) {
			api.WriteError(w, app.NewError(contract.ErrorCodeCsrfFailed, "Cross-origin request rejected"))
			return
		}
		h := w.Header()
		h.Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte("Cross-origin request rejected"))
		return
	}
	call, err := api.Identify(w, r, s.settings)
	if err != nil {
		logs.Error("server.identify", err, "code", db.Code(err))
		internalError(w, r)
		return
	}
	if call.Principal == nil && !isPublic(p) {
		s.refuse(w, r)
		return
	}
	if isV1(p) {
		s.api.Serve(call)
		return
	}
	if p != "/" && strings.HasSuffix(p, "/") && !isAPI(p) {
		u := url.URL{Path: strings.TrimRight(path.Clean(p), "/"), RawQuery: r.URL.RawQuery}
		http.Redirect(w, r, u.String(), http.StatusPermanentRedirect)
		return
	}
	if _, pattern := s.mux.Handler(r); pattern == "" && isAPI(p) {
		api.WriteError(w, app.NewError(contract.ErrorCodeNotFound, "Not found"))
		return
	}
	s.mux.ServeHTTP(w, r)
}

func (s *Server) refuse(w http.ResponseWriter, r *http.Request) {
	users, err := auth.CountUsers(db.Current().Session())
	if err != nil {
		logs.Error("server.count_users", err, "code", db.Code(err))
		internalError(w, r)
		return
	}
	p := r.URL.Path
	if isAPI(p) {
		e := app.NewError(contract.ErrorCodeUnauthenticated, "Authentication required")
		if users == 0 {
			e = app.NewError(contract.ErrorCodeSetupRequired, "Setup has not been completed")
		}
		if isV1(p) {
			w.Header().Set("WWW-Authenticate", "Bearer")
		}
		api.WriteError(w, e)
		return
	}
	to := "/setup"
	if users > 0 {
		target := r.URL.EscapedPath()
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		to = "/login?redirectTo=" + strings.ReplaceAll(url.QueryEscape(target), "+", "%20")
	}
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusSeeOther)
}

// crossSiteWrite: a write outside /api/v1 that does not come from the app's own pages. Inside, bind checks requests with a
// cookie and lets bearer ones through. A form posted from a page with `Referrer-Policy: no-referrer` sends `Origin: null`
// even to its own server; the browser then says where it came from in Sec-Fetch-Site, which page scripts cannot set.
func crossSiteWrite(r *http.Request, settings *api.Settings) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	if isV1(r.URL.Path) {
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == settings.OriginOf(r) {
		return false
	}
	return !(origin == "null" && r.Header.Get("Sec-Fetch-Site") == "same-origin")
}
