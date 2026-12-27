package web

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/api"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// dist is the built web app (`bun run build`): text files gzipped, everything else as it is. A checkout that was not
// built has none, and the server then only has the API.
//
//go:embed all:dist
var dist embed.FS

const (
	htmlType  = "text/html; charset=utf-8"
	noCache   = "no-cache"
	immutable = "public, max-age=31536000, immutable"
)

// asset is a file of the app. It is read when it is sent: held in memory, the app would be a third of the idle server.
type asset struct {
	open  func() (io.ReadCloser, error)
	size  int
	gzip  bool
	mime  string
	etag  string
	cache string
}

func newAsset(name string, body []byte, zipped bool, open func() (io.ReadCloser, error)) asset {
	sum := sha256.Sum256(body)
	a := asset{open: open, size: len(body), gzip: zipped, mime: mimeTypes[path.Ext(name)], etag: `"` + hex.EncodeToString(sum[:16]) + `"`, cache: noCache}
	if strings.HasPrefix(name, "/_app/immutable/") {
		a.cache = immutable
	}
	return a
}

// webApp is every file of the app and the pages the server makes of them.
type webApp struct {
	files map[string]asset
	// shell is the one page of the app, by language.
	shell map[string]asset
	csp   string
	// styles are the link tags of the app's stylesheet, for the pages without the app.
	styles string
}

// mimeTypes are the types of the files of the app; the table of the system must not decide what the browser gets.
var mimeTypes = map[string]string{
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
	".woff2": "font/woff2", ".json": "application/json", ".html": htmlType,
}

var (
	inlineScript = regexp.MustCompile(`(?s)<script>(.*?)</script>`)
	stylesheet   = regexp.MustCompile(`<link [^>]*rel="stylesheet"[^>]*>`)
)

// loadApp reads what the build left in files. Where there is no app, shell is empty.
func loadApp(files fs.FS) (*webApp, error) {
	a := &webApp{files: map[string]asset{}, shell: map[string]asset{}, csp: policy(nil)}
	err := fs.WalkDir(files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasPrefix(path.Base(name), ".") {
			return err
		}
		body, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		plain, zipped := strings.CutSuffix("/"+name, ".gz")
		a.files[plain] = newAsset(plain, body, zipped, func() (io.ReadCloser, error) { return files.Open(name) })
		return nil
	})
	if err != nil {
		return nil, err
	}
	index, ok := a.files["/index.html"]
	if !ok {
		return a, nil
	}
	delete(a.files, "/index.html")
	html, err := index.text()
	if err != nil {
		return nil, err
	}
	var hashes []string
	for _, m := range inlineScript.FindAllSubmatch(html, -1) {
		sum := sha256.Sum256(m[1])
		hashes = append(hashes, "'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'")
	}
	a.csp = policy(hashes)
	a.styles = string(bytes.Join(stylesheet.FindAll(html, -1), nil))
	for _, locale := range []string{"de", "en"} {
		page := bytes.Replace(html, []byte(`<html lang="de">`), []byte(`<html lang="`+locale+`">`), 1)
		zipped, err := compress(page)
		if err != nil {
			return nil, err
		}
		a.shell[locale] = newAsset("/index.html", zipped, true, func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(zipped)), nil
		})
	}
	return a, nil
}

func (a asset) text() ([]byte, error) {
	body, err := a.open()
	if err != nil {
		return nil, err
	}
	defer body.Close()
	if a.gzip {
		if body, err = gzip.NewReader(body); err != nil {
			return nil, err
		}
	}
	return io.ReadAll(body)
}

func compress(text []byte) ([]byte, error) {
	var b bytes.Buffer
	w, err := gzip.NewWriterLevel(&b, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	_, err = w.Write(text)
	if err == nil {
		err = w.Close()
	}
	return b.Bytes(), err
}

// policy is the content security policy of every page; the inline scripts of the shell are let in by their hashes.
func policy(scripts []string) string {
	return strings.Join([]string{
		"default-src 'self'", strings.Join(append([]string{"script-src 'self'"}, scripts...), " "),
		"style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'",
		"worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
	}, "; ")
}

func (a asset) send(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", a.mime)
	h.Set("Cache-Control", a.cache)
	h.Set("ETag", a.etag)
	if sameETag(r.Header.Get("If-None-Match"), a.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	size, open := a.size, a.open
	if a.gzip {
		h.Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) {
			h.Set("Content-Encoding", "gzip")
		} else {
			text, err := a.text()
			if err != nil {
				assetFailed(w, err)
				return
			}
			size, open = len(text), func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(text)), nil }
		}
	}
	body, err := open()
	if err != nil {
		assetFailed(w, err)
		return
	}
	defer body.Close()
	h.Set("Content-Length", strconv.Itoa(size))
	if r.Method != http.MethodHead {
		io.Copy(w, body)
	}
}

func assetFailed(w http.ResponseWriter, err error) {
	logs.Error("web.asset", err)
	http.Error(w, "Internal Error", http.StatusInternalServerError)
}

// sameETag: If-None-Match may list several tags, and a proxy may have weakened them (`W/"…"`).
func sameETag(header, etag string) bool {
	for tag := range strings.SplitSeq(header, ",") {
		if tag = strings.TrimSpace(tag); tag == "*" || strings.TrimPrefix(tag, "W/") == etag {
			return true
		}
	}
	return false
}

func acceptsGzip(r *http.Request) bool {
	for part := range strings.SplitSeq(r.Header.Get("Accept-Encoding"), ",") {
		name, q, _ := strings.Cut(strings.ReplaceAll(part, " ", ""), ";q=")
		if (strings.EqualFold(name, "gzip") || name == "*") && strings.Trim(q, "0.") != "" || strings.EqualFold(name, "gzip") && q == "" {
			return true
		}
	}
	return false
}

// file answers a request for a file of the app, false when it is none. They hold no data of anybody: no sign-in.
func (a *webApp) file(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	name := r.URL.Path
	switch name {
	case "/sw.js":
		name = "/service-worker.js"
	case "/offline":
		name = "/offline/" + localeOf(r) + ".html"
		w.Header().Set("Vary", "Accept-Language, Cookie")
	}
	f, ok := a.files[name]
	switch {
	case ok:
	case r.URL.Path == "/manifest.webmanifest":
		sendManifest(w, r)
		return true
	case strings.HasPrefix(name, "/_app/") || r.URL.Path == "/sw.js" || r.URL.Path == "/offline":
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "Not found", http.StatusNotFound)
		return true
	default:
		return false
	}
	if f.mime == htmlType {
		w.Header().Set("Content-Security-Policy", a.csp)
	}
	f.send(w, r)
	return true
}

// page answers with the shell of the app, which shows the page of the address by itself.
func (a *webApp) page(w http.ResponseWriter, r *http.Request) {
	shell, ok := a.shell[localeOf(r)]
	if !ok {
		http.Error(w, "This server was built without the web app.", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Security-Policy", a.csp)
	w.Header().Set("Vary", "Accept-Language, Cookie")
	shell.send(w, r)
}

// signIn sends a visitor of /login on who has nothing to do there: to the first setup, or to where they wanted to go.
func signIn(call *api.Call) (target string, err error) {
	if call.Principal != nil {
		return safeRedirect(call.R.URL.Query().Get("redirectTo")), nil
	}
	users, err := auth.CountUsers(db.Current().Session())
	if err != nil || users > 0 {
		return "", err
	}
	return "/setup", nil
}

// safeRedirect is an address of this server, "/" in place of any other.
func safeRedirect(to string) string {
	if isLocalURL(to) {
		return to
	}
	return "/"
}

// isLocalURL only allows relative addresses of this server ("/foo?bar=1"): no absolute or protocol-relative ones, no
// backslash tricks and no control characters.
func isLocalURL(to string) bool {
	if !strings.HasPrefix(to, "/") || strings.HasPrefix(to, "//") || strings.HasPrefix(to, `/\`) ||
		strings.ContainsFunc(to, func(r rune) bool { return r < 0x20 || r == 0x7f || r == '\\' }) {
		return false
	}
	u, err := url.Parse(to)
	return err == nil && u.Host == "" && u.Scheme == ""
}
