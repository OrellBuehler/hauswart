package web

import (
	"encoding/json/v2"
	"net/http"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// The colours of the app's background (`src/lib/pwa/colors.ts`).
const (
	lightColor = "#fafbfc"
	darkColor  = "#0e0f13"
)

type manifestIcon struct {
	Src     string `json:"src"`
	Sizes   string `json:"sizes"`
	Type    string `json:"type"`
	Purpose string `json:"purpose"`
}

type manifestShortcut struct {
	Name      string         `json:"name"`
	ShortName string         `json:"short_name"`
	URL       string         `json:"url"`
	Icons     []manifestIcon `json:"icons"`
}

type manifestColors struct {
	Theme      string `json:"theme_color"`
	Background string `json:"background_color"`
}

// The icons are rendered by scripts/generate-pwa-icons.ts into static/icons.
var manifestIcons = []manifestIcon{
	{"/icons/icon-192.png", "192x192", "image/png", "any"},
	{"/icons/icon-512.png", "512x512", "image/png", "any"},
	{"/icons/icon-maskable-512.png", "512x512", "image/png", "maskable"},
}

// sendManifest describes the installed app in the visitor's language. A manifest holds one pair of colours, the light
// one (plus the dark one for the platforms that read it).
func sendManifest(w http.ResponseWriter, r *http.Request) {
	locale := localeOf(r)
	name := i18n.T(locale, "app_name")
	// Long-press menu of the home screen icon. The two ways to put an expense in come first: Android shows about four.
	var shortcuts []manifestShortcut
	for _, s := range [][2]string{
		{"pwa_shortcut_expense", "/costs/quick"}, {"pwa_shortcut_receipt", "/costs/quick?mode=receipt"}, {"task_new", "/tasks/new"},
		{"defect_new", "/defects/new"}, {"nav_emergency", "/emergency"}, {"search_page_title", "/search"},
	} {
		text := i18n.T(locale, s[0])
		shortcuts = append(shortcuts, manifestShortcut{text, text, s[1], manifestIcons[:1]})
	}
	body, err := json.Marshal(struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		ShortName   string `json:"short_name"`
		Description string `json:"description"`
		Lang        string `json:"lang"`
		StartURL    string `json:"start_url"`
		Scope       string `json:"scope"`
		Display     string `json:"display"`
		manifestColors
		Dark       manifestColors     `json:"color_scheme_dark"`
		Categories []string           `json:"categories"`
		Icons      []manifestIcon     `json:"icons"`
		Shortcuts  []manifestShortcut `json:"shortcuts"`
	}{
		"/", name, name, i18n.T(locale, "app_tagline"), locale, "/", "/", "standalone", manifestColors{lightColor, lightColor},
		manifestColors{darkColor, darkColor}, []string{"lifestyle", "productivity", "utilities"}, manifestIcons, shortcuts,
	})
	if err != nil {
		logs.Error("web.manifest", err)
		http.Error(w, "Internal Error", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/manifest+json")
	h.Set("Cache-Control", "public, max-age=3600")
	h.Set("Vary", "Accept-Language")
	w.Write(body)
}

// localeOf is the visitor's language: the cookie of the account's, then the browser's, then German.
func localeOf(r *http.Request) string {
	if c, err := r.Cookie("PARAGLIDE_LOCALE"); err == nil && (c.Value == "de" || c.Value == "en") {
		return c.Value
	}
	best, weight := "de", 0.0
	for part := range strings.SplitSeq(r.Header.Get("Accept-Language"), ",") {
		tag, q, weighted := strings.Cut(strings.ReplaceAll(part, " ", ""), ";q=")
		n := 1.0
		if weighted {
			var err error
			if n, err = strconv.ParseFloat(q, 64); err != nil {
				continue
			}
		}
		base, _, _ := strings.Cut(strings.ToLower(tag), "-")
		if n > weight && (base == "de" || base == "en") {
			best, weight = base, n
		}
	}
	return best
}
