package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// recordedDate is how the recorder writes a JavaScript Date.
type recordedDate struct {
	MS int64 `json:"$date"`
}

func (d *recordedDate) instant() *dates.Instant {
	if d == nil {
		return nil
	}
	return ptr(dates.Instant(d.MS))
}

type recordedFeed struct {
	ID                  string        `json:"id"`
	UserID              string        `json:"userId"`
	Name                string        `json:"name"`
	TokenHash           string        `json:"tokenHash"`
	TokenEnc            string        `json:"tokenEnc"`
	Scope               string        `json:"scope"`
	IncludeEstimated    bool          `json:"includeEstimated"`
	IncludePreparations bool          `json:"includePreparations"`
	IncludeDefects      bool          `json:"includeDefects"`
	IncludeWarranties   bool          `json:"includeWarranties"`
	AlarmTime           *string       `json:"alarmTime"`
	AlarmDaysBefore     int64         `json:"alarmDaysBefore"`
	Locale              string        `json:"locale"`
	LastFetchedAt       *recordedDate `json:"lastFetchedAt"`
	CreatedAt           recordedDate  `json:"createdAt"`
	UpdatedAt           recordedDate  `json:"updatedAt"`
}

func (f recordedFeed) row() row.IcalFeed {
	return row.IcalFeed{
		ID: f.ID, UserID: f.UserID, Name: f.Name, TokenHash: f.TokenHash, TokenEnc: f.TokenEnc, Scope: f.Scope,
		IncludeEstimated: f.IncludeEstimated, IncludePreparations: f.IncludePreparations, IncludeDefects: f.IncludeDefects,
		IncludeWarranties: f.IncludeWarranties, AlarmTime: f.AlarmTime, AlarmDaysBefore: f.AlarmDaysBefore, Locale: f.Locale,
		LastFetchedAt: f.LastFetchedAt.instant(), CreatedAt: *f.CreatedAt.instant(), UpdatedAt: *f.UpdatedAt.instant(),
	}
}

type recordedEntryOptions struct {
	Locale           string   `json:"locale"`
	Scope            string   `json:"scope"`
	UserID           *string  `json:"userId"`
	IncludeEstimated bool     `json:"includeEstimated"`
	Tasks            bool     `json:"tasks"`
	Preparations     bool     `json:"preparations"`
	Defects          bool     `json:"defects"`
	Warranties       bool     `json:"warranties"`
	Appointments     bool     `json:"appointments"`
	Insurance        bool     `json:"insurance"`
	SkipTaskSources  []string `json:"skipTaskSources"`
}

// entryAsRecorded is an entry in the shape of TypeScript.
func entryAsRecorded(e CalendarEntry) map[string]any {
	var date any = e.When.StartDate
	switch {
	case !e.When.AllDay:
		date = map[string]any{"startsAt": e.When.StartsAt, "endsAt": e.When.EndsAt}
	case e.Kind == contract.CalendarItemKindAppointments || e.When.EndDate != dates.AddDays(e.When.StartDate, 1):
		date = map[string]any{"start": e.When.StartDate, "end": e.When.EndDate}
	}
	out := map[string]any{
		"kind": e.Kind, "itemId": e.ItemID, "instance": e.Instance, "uid": e.UID, "date": date, "summary": e.Summary,
		"description": e.Description, "path": e.Path, "alarmable": e.Alarmable, "lastModified": e.LastModified,
	}
	if e.Location != nil {
		out["location"] = *e.Location
	}
	if e.Status != "" {
		out["status"] = e.Status
	}
	if e.Kind == contract.CalendarItemKindAppointments {
		out["busy"] = e.Busy
	}
	if e.Categories != nil {
		out["categories"] = e.Categories
	}
	return out
}

// asUser is the context with a caller, for the services that are one person's own.
func asUser(c *app.Ctx, id string) *app.Ctx {
	c.User = &app.User{ID: id}
	return c
}

func TestCalendarAgainstTypeScript(t *testing.T) {
	// The recorded tokens were encrypted with the development key.
	t.Setenv("NODE_ENV", "test")
	golden.ReplayDB(t, "testdata/calendar.json.gz", map[string]any{
		"readCalendarEntries": func(c *app.Ctx, o recordedEntryOptions) ([]map[string]any, error) {
			found, err := readCalendarEntries(c, EntryOptions{
				Locale: o.Locale, Scope: o.Scope, UserID: o.UserID, IncludeEstimated: o.IncludeEstimated, Tasks: o.Tasks,
				Preparations: o.Preparations, Defects: o.Defects, Warranties: o.Warranties, Appointments: o.Appointments,
				Insurance: o.Insurance, SkipTaskSources: o.SkipTaskSources,
			})
			return mapSlice(found, entryAsRecorded), err
		},
		"buildFeedCalendar": func(c *app.Ctx, f recordedFeed, origin string) (map[string]any, error) {
			ics, etag, err := FeedCalendar(c, f.row(), origin)
			return map[string]any{"ics": ics, "etag": etag}, err
		},
		"listFeeds": func(c *app.Ctx, userID string) ([]contract.CalendarFeed, error) {
			page, err := ListCalendarFeeds(asUser(c, userID), "")
			return page.Items, err
		},
		"getFeed": func(c *app.Ctx, userID, id string) (contract.CalendarFeed, error) {
			f, err := ownFeed(c, userID, id)
			return wireFeed(f, ""), err
		},
		"createFeed": func(c *app.Ctx, userID string, in contract.CreateCalendarFeedRequest) (contract.CalendarFeed, error) {
			out, err := CreateCalendarFeed(asUser(c, userID), in, "")
			out.URL = nil
			return out, err
		},
		"updateFeed": func(c *app.Ctx, userID, id string, patch contract.UpdateCalendarFeedRequest) (contract.CalendarFeed, error) {
			return UpdateCalendarFeed(asUser(c, userID), id, patch, "")
		},
		"rotateFeed": func(c *app.Ctx, userID, id string) (contract.CalendarFeed, error) {
			out, err := RotateCalendarFeed(asUser(c, userID), id, "")
			out.URL = nil
			return out, err
		},
		"revokeFeed": func(c *app.Ctx, userID, id string) error {
			return DeleteCalendarFeed(asUser(c, userID), id)
		},
		"findFeedByToken": FeedByToken,
		"touchFeedFetched": func(c *app.Ctx, f recordedFeed) error {
			return TouchFeed(c, f.row())
		},
	}, "feedUrl")
}
