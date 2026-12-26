package web

// The pages behind a guest link, for people without an account: rendered here, without any script.

import (
	"bytes"
	"embed"
	"encoding/json/v2"
	"html/template"
	"net/http"
	"regexp"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

//go:embed templates/*.html
var templateFiles embed.FS

var guestTemplates = template.Must(template.New("").Funcs(template.FuncMap{
	"t":      translate,
	"labels": calloutLabels,
	// rendered marks HTML that the Markdown renderer's sanitiser made.
	"rendered": func(html string) template.HTML { return template.HTML(html) },
}).ParseFS(templateFiles, "templates/*.html"))

// translate is a message with its values given as name, value, name, value.
func translate(locale, key string, values ...any) string {
	args := i18n.Args{}
	for i := 0; i+1 < len(values); i += 2 {
		value := values[i+1]
		if text, ok := value.(*string); ok && text != nil {
			value = *text
		}
		args[values[i].(string)] = value
	}
	return i18n.T(locale, key, args)
}

// calloutLabels are the words the stylesheet puts above secret blocks and callouts of a rendered page.
func calloutLabels(locale string) (template.CSS, error) {
	var out []string
	for _, label := range [][2]string{
		{"--hw-secret-label", "docs_secret_label"}, {"--hw-info-label", "docs_callout_info"},
		{"--hw-warning-label", "docs_callout_warning"},
	} {
		text, err := json.Marshal(i18n.T(locale, label[1]))
		if err != nil {
			return "", err
		}
		out = append(out, label[0]+": "+string(text))
	}
	return template.CSS(strings.Join(out, "; ")), nil
}

type guestContact struct {
	Name, Company, Phone, Email string
	Call, Mail                  template.URL
}

type guestContactList struct {
	Title  string
	List   []guestContact
	Urgent bool
}

type guestGroup struct {
	Title string
	Pages []core.GuestPageLink
}

type guestText struct{ Locale, Title, Body string }

// guestView is what a guest template shows.
type guestView struct {
	// Lang is the visitor's language, Locale the link's.
	Lang, Locale, Title string
	Styles              template.HTML
	Secrets             bool
	Token               string
	// Failure of the PIN form: wrong or limited.
	Failure           string
	Home              *core.GuestHome
	Emergency, Others guestContactList
	Groups            []guestGroup
	Empty             bool
	Page              *core.GuestPage
	Errors            []guestText
}

func (s *Server) guestRoutes() {
	for path, page := range map[string]func(http.ResponseWriter, *http.Request, int, string){
		"/g/{token}":             s.guestHome,
		"/g/{token}/docs/{slug}": s.guestDoc,
	} {
		s.mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) { page(w, r, http.StatusOK, "") })
		s.mux.HandleFunc("POST "+path, func(w http.ResponseWriter, r *http.Request) { s.guestUnlock(w, r, page) })
	}
	s.mux.HandleFunc("GET /g/{token}/files/{id}", s.guestFile)
	s.mux.HandleFunc("/g/", s.guestElsewhere)
}

func (s *Server) renderGuest(w http.ResponseWriter, r *http.Request, status int, name string, view guestView) {
	view.Lang, view.Styles = localeOf(r), template.HTML(s.app.styles)
	var out bytes.Buffer
	if err := guestTemplates.ExecuteTemplate(&out, name, view); err != nil {
		guestFailed(w, r, err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", htmlType)
	h.Set("Content-Security-Policy", s.app.csp)
	w.WriteHeader(status)
	w.Write(out.Bytes())
}

func guestFailed(w http.ResponseWriter, r *http.Request, err error) {
	logs.Error("guest.failed", err)
	internalError(w, r)
}

// guestRefused is the error page of a status and a kind (gone, page or rate), in both languages.
func (s *Server) guestRefused(w http.ResponseWriter, r *http.Request, status int, kind string) {
	key := map[string]string{"gone": "guest_gone", "page": "guest_page_missing", "rate": "guest_limited"}[kind]
	var texts []guestText
	for _, locale := range []string{"de", "en"} {
		texts = append(texts, guestText{locale, i18n.T(locale, key+"_title"), i18n.T(locale, key+"_body")})
	}
	s.renderGuest(w, r, status, "error", guestView{Title: texts[0].Title, Errors: texts})
}

// guestGate is what every guest request passes: per-address and per-link rate limits, then the token. Unknown, revoked,
// expired, not yet valid and closed links all end in the same 404, so the answer never says which it was. A status
// other than 0 refuses the request.
func (s *Server) guestGate(c *app.Ctx, r *http.Request) (link *row.GuestLink, locked bool, status int, err error) {
	address := s.settings.AddressOf(r)
	if auth.ShareRequests.Hit(address) != nil || auth.ShareMisses.Peek(address) != nil {
		return nil, false, http.StatusTooManyRequests, nil
	}
	cookie := ""
	if k, err := r.Cookie(core.GuestCookie); err == nil {
		cookie = k.Value
	}
	link, state, err := core.GuestAccess(c, r.PathValue("token"), cookie)
	switch {
	case err != nil:
		return nil, false, 0, err
	case state == core.GuestUnknown:
		// The miss counts; the limit shows with the next request.
		_ = auth.ShareMisses.Hit(address)
		return nil, false, http.StatusNotFound, nil
	case state == core.GuestGone:
		return nil, false, http.StatusNotFound, nil
	case auth.ShareTokenRequests.Hit("g:"+link.ID) != nil:
		return nil, false, http.StatusTooManyRequests, nil
	}
	return link, state == core.GuestLocked, 0, nil
}

func refusalKind(status int) string {
	if status == http.StatusTooManyRequests {
		return "rate"
	}
	return "gone"
}

// guestPassed answers a request that the gate refuses or that stops at the PIN form; nil then.
func (s *Server) guestPassed(c *app.Ctx, w http.ResponseWriter, r *http.Request, status int, failure string) *row.GuestLink {
	link, locked, refused, err := s.guestGate(c, r)
	switch {
	case err != nil:
		guestFailed(w, r, err)
	case refused != 0:
		s.guestRefused(w, r, refused, refusalKind(refused))
	case locked:
		title := i18n.T(link.Locale, "guest_pin_title")
		s.renderGuest(w, r, status, "pin", guestView{Locale: link.Locale, Title: title, Failure: failure})
	default:
		return link
	}
	return nil
}

var notDialled = regexp.MustCompile(`[^+0-9]`)

func guestContacts(title string, urgent bool, contacts []core.GuestContact) guestContactList {
	out := guestContactList{Title: title, Urgent: urgent}
	for _, k := range contacts {
		view := guestContact{Name: k.Name}
		if k.Company != nil && *k.Company != k.Name {
			view.Company = *k.Company
		}
		if k.Phone != nil && *k.Phone != "" {
			view.Phone = *k.Phone
			view.Call = template.URL("tel:" + notDialled.ReplaceAllString(*k.Phone, ""))
		}
		if k.Email != nil && *k.Email != "" {
			view.Email = *k.Email
			view.Mail = template.URL("mailto:" + *k.Email)
		}
		out.List = append(out.List, view)
	}
	return out
}

func (s *Server) guestHome(w http.ResponseWriter, r *http.Request, status int, failure string) {
	c := app.Background()
	link := s.guestPassed(c, w, r, status, failure)
	if link == nil {
		return
	}
	token := r.PathValue("token")
	err := core.RecordGuestView(c, *link)
	var home core.GuestHome
	if err == nil {
		home, err = core.GetGuestHome(c, *link, token)
	}
	if err != nil {
		guestFailed(w, r, err)
		return
	}
	view := guestView{Locale: link.Locale, Title: home.HouseholdName, Secrets: link.IncludeSecrets, Token: token, Home: &home}
	section := func(name string) string { return i18n.T(link.Locale, "guest_section_"+name) }
	view.Emergency = guestContacts(section("emergency_contacts"), true, home.EmergencyContacts)
	view.Others = guestContacts(section("contacts"), false, home.Contacts)
	for _, group := range []guestGroup{
		{"emergency", home.Pages.Emergency}, {"rules", home.Pages.Rules}, {"howto", home.Pages.Howto}, {"other", home.Pages.Other},
	} {
		if len(group.Pages) > 0 {
			view.Groups = append(view.Groups, guestGroup{section(group.Title), group.Pages})
		}
	}
	view.Empty = len(home.EmergencyContacts)+len(home.Contacts)+len(home.Devices)+len(view.Groups) == 0
	s.renderGuest(w, r, status, "home", view)
}

func (s *Server) guestDoc(w http.ResponseWriter, r *http.Request, status int, failure string) {
	c := app.Background()
	link := s.guestPassed(c, w, r, status, failure)
	if link == nil {
		return
	}
	token := r.PathValue("token")
	page, err := core.GetGuestPage(c, *link, token, r.PathValue("slug"))
	if err == nil && page == nil {
		s.guestRefused(w, r, http.StatusNotFound, "page")
		return
	}
	if err == nil {
		err = core.RecordGuestView(c, *link)
	}
	if err != nil {
		guestFailed(w, r, err)
		return
	}
	s.renderGuest(w, r, status, "doc", guestView{
		Locale: link.Locale, Title: page.Title, Secrets: link.IncludeSecrets, Token: token, Page: page,
	})
}

func seeOther(w http.ResponseWriter, location string) {
	w.Header().Set("Location", location)
	w.WriteHeader(http.StatusSeeOther)
}

// guestUnlock is the form behind the PIN gate: a right PIN is remembered in a cookie of this link, a wrong one shows the
// page it was posted from again.
func (s *Server) guestUnlock(w http.ResponseWriter, r *http.Request, page func(http.ResponseWriter, *http.Request, int, string)) {
	c := app.Background()
	link, locked, refused, err := s.guestGate(c, r)
	switch {
	case err != nil:
		guestFailed(w, r, err)
		return
	case refused != 0:
		s.guestRefused(w, r, refused, refusalKind(refused))
		return
	case !locked:
		seeOther(w, r.URL.EscapedPath())
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 512<<10)
	unlock, err := core.AttemptGuestPIN(c, *link, js.Trim(r.PostFormValue("pin")), s.settings.AddressOf(r))
	switch {
	case err != nil:
		if !app.HasCode(err, contract.ErrorCodeRateLimited) {
			guestFailed(w, r, err)
			return
		}
		page(w, r, http.StatusTooManyRequests, "limited")
	case unlock == nil:
		page(w, r, http.StatusBadRequest, "wrong")
	default:
		// Secure unless HAUSWART_COOKIE_SECURE=false says that the server is reached over plain HTTP.
		http.SetCookie(w, &http.Cookie{ // nosemgrep: go.lang.security.audit.net.cookie-missing-secure.cookie-missing-secure
			Name: core.GuestCookie, Value: unlock.Value, Path: "/g/" + r.PathValue("token"),
			Expires: dates.Instant(unlock.Expires).Time(), HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: !config.InsecureCookies(),
		})
		seeOther(w, r.URL.EscapedPath())
	}
}

// guestFileRefused answers a download as the framework did: a browser gets the page, everything else the kind.
func (s *Server) guestFileRefused(w http.ResponseWriter, r *http.Request, status int, kind string) {
	if strings.Contains(r.Header.Get("Accept"), "text/html") {
		s.guestRefused(w, r, status, kind)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write([]byte(`{"message":"` + kind + `"}`))
}

func (s *Server) guestFile(w http.ResponseWriter, r *http.Request) {
	c := app.Background()
	link, locked, refused, err := s.guestGate(c, r)
	switch {
	case err != nil:
		guestFailed(w, r, err)
		return
	case refused != 0:
		s.guestFileRefused(w, r, refused, refusalKind(refused))
		return
	case locked:
		s.guestFileRefused(w, r, http.StatusNotFound, "gone")
		return
	}
	file, err := core.OpenGuestFile(c, *link, r.PathValue("id"))
	if err == nil && file == nil {
		s.guestFileRefused(w, r, http.StatusNotFound, "page")
		return
	}
	var answer contract.Binary
	if err == nil {
		answer, err = files.Answer(r, *file)
	}
	if err == nil {
		h := w.Header()
		for name, values := range answer.Header {
			// Guest answers keep their own referrer policy.
			if name != "Referrer-Policy" {
				h[name] = values
			}
		}
		err = files.Send(w, r, answer.Status, answer.File)
	}
	if err != nil {
		guestFailed(w, r, err)
	}
}

// guestElsewhere is every other address under /g/.
func (s *Server) guestElsewhere(w http.ResponseWriter, r *http.Request) {
	if p := r.URL.Path; strings.HasSuffix(p, "/") && p != "/g/" {
		w.Header().Set("Location", "/"+strings.Trim(r.URL.EscapedPath(), "/"))
		w.WriteHeader(http.StatusPermanentRedirect)
		return
	}
	s.guestRefused(w, r, http.StatusNotFound, "gone")
}
