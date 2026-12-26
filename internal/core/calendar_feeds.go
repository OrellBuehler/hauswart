package core

import (
	"cmp"
	"crypto/subtle"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/ical"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const feedFetchTouchMS = 5 * 60 * 1000

// shareToken is 32 random bytes as base64url; only its hash is stored of a token that must not be shown again.
var shareToken = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

// sameHash compares two hex digests in constant time.
func sameHash(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// wireFeed is the feed with its address, which is null when the stored token cannot be decrypted any more.
func wireFeed(f row.IcalFeed, origin string) contract.CalendarFeed {
	out := wire[contract.CalendarFeed](f, "URL")
	token, err := secrets.Decrypt(f.TokenEnc)
	if err != nil {
		logs.Warn("calendar.feed_token_unreadable", "feedId", f.ID, "name", logs.Kind(err))
		return out
	}
	out.URL = ptr(origin + "/api/public/cal/" + token + ".ics")
	return out
}

func ownFeed(c *app.Ctx, userID, id string) (row.IcalFeed, error) {
	f, err := db.Find[row.IcalFeed](c.DB, "WHERE id = ? AND user_id = ? AND revoked_at IS NULL", id, userID)
	if err != nil || f == nil {
		return row.IcalFeed{}, orNotFound(err, "Calendar feed")
	}
	return *f, nil
}

// ListCalendarFeeds are the caller's feeds, their addresses starting with origin.
func ListCalendarFeeds(c *app.Ctx, origin string) (contract.Page[contract.CalendarFeed], error) {
	feeds, err := db.List[row.IcalFeed](c.DB, "WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at, id", c.User.ID)
	return contract.Page[contract.CalendarFeed]{
		Items: mapSlice(feeds, func(f row.IcalFeed) contract.CalendarFeed { return wireFeed(f, origin) }),
	}, err
}

// newFeedToken is a new token as the columns that keep it.
func newFeedToken() (db.Set, error) {
	token := secrets.Token()
	encrypted, err := secrets.Encrypt(token)
	return db.Set{"token_hash": secrets.Hash(token), "token_enc": encrypted}, err
}

func CreateCalendarFeed(c *app.Ctx, in contract.CreateCalendarFeedRequest, origin string) (out contract.CalendarFeed, err error) {
	err = c.Tx(func() error {
		existing, err := db.Count[row.IcalFeed](c.DB, "WHERE user_id = ? AND revoked_at IS NULL", c.User.ID)
		if err != nil {
			return err
		}
		if existing >= contract.MaxFeedsPerUser {
			return app.Conflict("At most 10 calendar feeds per user")
		}
		set, err := newFeedToken()
		if err != nil {
			return err
		}
		maps.Copy(set, db.From(in, "locale"))
		set["user_id"] = c.User.ID
		if set["locale"], err = feedLocale(c, in.Locale); err != nil {
			return err
		}
		f, err := db.Insert[row.IcalFeed](c.DB, set)
		out = wireFeed(f, origin)
		return err
	})
	return out, err
}

// feedLocale is the language asked for, else that of the caller's account.
func feedLocale(c *app.Ctx, asked *string) (string, error) {
	if asked != nil {
		return *asked, nil
	}
	locale, err := db.QueryOne[string](c.DB, "SELECT locale FROM users WHERE id = ?", c.User.ID)
	if err != nil || locale == nil {
		return "de", err
	}
	return *locale, nil
}

func changeFeed(c *app.Ctx, id string, set db.Set, origin string) (out contract.CalendarFeed, err error) {
	err = c.Tx(func() error {
		if _, err := ownFeed(c, c.User.ID, id); err != nil {
			return err
		}
		f, err := db.UpdateOne[row.IcalFeed](c.DB, set, "WHERE id = ?", id)
		if err == nil && f != nil {
			out = wireFeed(*f, origin)
		}
		return err
	})
	return out, err
}

func UpdateCalendarFeed(c *app.Ctx, id string, patch contract.UpdateCalendarFeedRequest, origin string) (contract.CalendarFeed, error) {
	return changeFeed(c, id, db.From(patch), origin)
}

// RotateCalendarFeed replaces the token: the old address stops working at once.
func RotateCalendarFeed(c *app.Ctx, id, origin string) (contract.CalendarFeed, error) {
	set, err := newFeedToken()
	if err != nil {
		return contract.CalendarFeed{}, err
	}
	return changeFeed(c, id, set, origin)
}

// DeleteCalendarFeed ends the feed for good; the stored token is wiped, the hash stays so the address stays dead.
func DeleteCalendarFeed(c *app.Ctx, id string) error {
	_, err := changeFeed(c, id, db.Set{"revoked_at": c.Instant(), "token_enc": ""}, "")
	return err
}

// FeedByToken is the live feed behind a token, nil when the token is malformed, unknown or revoked.
func FeedByToken(c *app.Ctx, token string) (*row.IcalFeed, error) {
	if !shareToken.MatchString(token) {
		return nil, nil
	}
	hash := secrets.Hash(token)
	f, err := db.Find[row.IcalFeed](c.DB, "WHERE token_hash = ?", hash)
	if err != nil || f == nil || f.RevokedAt != nil || !sameHash(f.TokenHash, hash) {
		return nil, err
	}
	return f, nil
}

// TouchFeed records a fetch, at most every few minutes so a polling client does not turn into a write per request.
func TouchFeed(c *app.Ctx, f row.IcalFeed) error {
	if f.LastFetchedAt != nil && c.Now-int64(*f.LastFetchedAt) < feedFetchTouchMS {
		return nil
	}
	_, err := db.Update[row.IcalFeed](c.DB, db.Set{"last_fetched_at": c.Instant(), "updated_at": f.UpdatedAt}, "WHERE id = ?", f.ID)
	return err
}

var sequenceEpoch = dates.DayNumber("2025-01-01") * dates.DayMS

// FeedCalendar is the calendar of a feed: the entries its scope covers as events, and its ETag. Everything in it comes
// from stored data, not from the time of the request, so both only change when the content does.
func FeedCalendar(c *app.Ctx, feed row.IcalFeed, origin string) (ics, etag string, err error) {
	zone := config.TimeZone()
	household, err := GetHousehold(c)
	if err != nil {
		return "", "", err
	}
	found, err := readCalendarEntries(c, EntryOptions{
		Locale: feed.Locale, Scope: feed.Scope, UserID: &feed.UserID, IncludeEstimated: feed.IncludeEstimated, Tasks: true,
		Preparations: feed.IncludePreparations, Defects: feed.IncludeDefects, Warranties: feed.IncludeWarranties,
		Appointments: true,
		// A defect's reminder task is the defect's deadline: the defect event stands for it.
		SkipTaskSources: []string{"defect"},
	})
	if err != nil {
		return "", "", err
	}
	newest := int64(feed.UpdatedAt)
	type keyed struct {
		key   string
		event ical.Event
	}
	events := make([]keyed, len(found))
	for i, e := range found {
		newest = max(newest, e.LastModified)
		event := ical.Event{
			UID: e.UID + "@hauswart", Summary: e.Summary, Description: e.Description, Location: or(e.Location, ""),
			URL: origin + e.Path, Status: e.Status, Busy: e.Busy, Categories: e.Categories,
			Sequence:     ptr(max(0, (e.LastModified-int64(sequenceEpoch))/60_000)),
			LastModified: ptr(e.LastModified),
		}
		key := e.When.StartDate
		if e.When.AllDay {
			event.Date, event.EndDate = e.When.StartDate, e.When.EndDate
		} else {
			event.StartsAt, event.EndsAt = e.When.StartsAt, e.When.EndsAt
			key = dates.LocalDate(zone, e.When.StartsAt) + "T" + dates.LocalTime(zone, e.When.StartsAt)
		}
		if feed.AlarmTime != nil && *feed.AlarmTime != "" && e.Alarmable {
			event.Alarm = &ical.Alarm{Time: *feed.AlarmTime, Zone: zone, DaysBefore: feed.AlarmDaysBefore}
		}
		events[i] = keyed{key, event}
	}
	slices.SortFunc(events, func(a, b keyed) int {
		return cmp.Or(collate.Compare(a.key, b.key), collate.Compare(a.event.UID, b.event.UID))
	})
	ics, err = ical.Build(ical.Calendar{
		Name: household.Name + ": " + feed.Name, ProdID: "-//hauswart//calendar feed//" + strings.ToUpper(feed.Locale),
		Events: mapSlice(events, func(k keyed) ical.Event { return k.event }), Now: newest,
	})
	return ics, ical.ETag(ics), err
}
