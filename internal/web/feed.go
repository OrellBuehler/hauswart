package web

import (
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
)

func plainAnswer(w http.ResponseWriter, status int, text string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(status)
	w.Write([]byte(text))
}

// limited answers a request over a rate limit.
func limited(w http.ResponseWriter, err error) {
	if e := app.AsError(err); e != nil {
		if details, ok := e.Details.(map[string]any); ok {
			if seconds, ok := details["retryAfterSeconds"].(int64); ok {
				w.Header().Set("Retry-After", strconv.FormatInt(seconds, 10))
			}
		}
	}
	plainAnswer(w, http.StatusTooManyRequests, "Too many requests")
}

func etagMatches(header, etag string) bool {
	if header == "" {
		return false
	}
	return strings.TrimSpace(header) == "*" || slices.ContainsFunc(strings.Split(header, ","), func(part string) bool {
		return strings.TrimPrefix(strings.TrimSpace(part), "W/") == etag
	})
}

// calendarFeed is `GET /api/public/cal/<token>.ics`. The token is the credential, so every failure looks the same (404)
// and guessing is rate limited per client address.
func (s *Server) calendarFeed(w http.ResponseWriter, r *http.Request) {
	token, ics := strings.CutSuffix(r.PathValue("file"), ".ics")
	if !ics {
		notFound(w)
		return
	}
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Robots-Tag", "noindex, nofollow")
	h.Set("Referrer-Policy", "no-referrer")

	address := s.settings.AddressOf(r)
	if err := auth.ShareRequests.Hit(address); err != nil {
		limited(w, err)
		return
	}
	if err := auth.ShareMisses.Peek(address); err != nil {
		limited(w, err)
		return
	}
	c := app.Background()
	fail := func(err error) {
		logs.Error("calendar.feed_failed", err, "code", db.Code(err))
		internalError(w, r)
	}
	feed, err := core.FeedByToken(c, token)
	if err != nil {
		fail(err)
		return
	}
	if feed == nil {
		// The miss counts; the limit shows with the next request.
		_ = auth.ShareMisses.Hit(address)
		plainAnswer(w, http.StatusNotFound, "Not found")
		return
	}
	if err := auth.ShareTokenRequests.Hit("cal:" + feed.ID); err != nil {
		limited(w, err)
		return
	}
	body, etag, err := core.FeedCalendar(c, *feed, s.settings.OriginOf(r))
	if err == nil {
		err = core.TouchFeed(c, *feed)
	}
	if err != nil {
		fail(err)
		return
	}
	h.Set("Cache-Control", "private, max-age=900")
	h.Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", "text/calendar; charset=utf-8")
	h.Set("Content-Disposition", `inline; filename="hauswart.ics"`)
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.Write([]byte(body))
}
