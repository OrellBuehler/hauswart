package homeassistant

import (
	"context"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// How far ahead calendar events are read.
	calendarHorizonDays = 60
	// With nothing to read, the connection is still checked this often so that its status stays true.
	idleCheckMS = 10 * 60 * 1000
)

// householdConnection is nil when there is none or it is switched off.
func householdConnection(c *app.Ctx) (*row.Connection, error) {
	conn, err := core.ConnectionOf(c, kind, nil)
	if err != nil || conn == nil || !conn.Enabled {
		return nil, err
	}
	return conn, nil
}

func connect(c *app.Ctx, conn row.Connection) (client, error) {
	resolved, err := core.ResolveConnection(c, conn)
	if err != nil {
		return client{}, err
	}
	return clientFor(resolved)
}

type pollResult struct {
	// Status is no_connection, backoff, idle, failed or ok.
	Status                                string
	Code                                  string
	Failures                              int64
	Read, Missing, Changed, AutoCompleted int64
}

// loggedMissing is the last list of unknown entities that was logged; only a pass touches it.
var loggedMissing string

func pollFailed(c *app.Ctx, conn row.Connection, err error) (pollResult, error) {
	logs.Failed("homeassistant.poll_failed", "code", errorCode(err))
	code := errorCode(err)
	failures, err := core.RecordConnectionFailure(c, conn, code)
	return pollResult{Status: "failed", Code: code, Failures: failures}, err
}

// pollStates reads the state of every watched entity once and hands the readings to the core. It skips while the
// connection is backing off after failures, unless ignoreBackoff. The outcome is recorded on the connection. An entity
// Home Assistant does not know is counted as missing and never stops the others.
func pollStates(ctx context.Context, c *app.Ctx, ignoreBackoff bool) (pollResult, error) {
	var none pollResult
	conn, err := householdConnection(c)
	if err != nil {
		return none, err
	}
	if conn == nil {
		return pollResult{Status: "no_connection"}, nil
	}
	if !ignoreBackoff && !core.DueForAttempt(*conn, c.Now, 0) {
		return pollResult{Status: "backoff"}, nil
	}
	needs, err := core.WatchedEntities(c)
	if err != nil {
		return none, err
	}
	watched := []string{}
	for _, id := range needs.EntityIDs {
		if entityIDRe.MatchString(id) {
			watched = append(watched, id)
		}
	}
	h, err := connect(c, *conn)
	if err != nil {
		return none, err
	}

	if len(watched) == 0 {
		if conn.Status == "ok" && conn.LastCheckedAt != nil && c.Now-int64(*conn.LastCheckedAt) < idleCheckMS {
			return pollResult{Status: "idle"}, nil
		}
		if _, err := h.config(ctx); err != nil {
			return pollFailed(c, *conn, err)
		}
		return pollResult{Status: "idle"}, core.RecordConnectionOK(c, conn.ID)
	}

	states, missing, err := h.entityStates(ctx, watched)
	if err != nil {
		return pollFailed(c, *conn, err)
	}
	if err := core.RecordConnectionOK(c, conn.ID); err != nil {
		return none, err
	}

	readings := make([]core.SignalReading, len(states))
	for i, s := range states {
		reading := core.SignalReading{Key: s.EntityID, Numeric: numericState(s.State), ChangedAt: c.Now}
		if !unavailable(s.State) {
			reading.Text = &s.State
		}
		if unit, ok := s.Attributes["unit_of_measurement"].(string); ok && unit != "" {
			reading.Unit = &unit
		}
		if at, ok := parseDateTime(s.LastChanged); ok {
			reading.ChangedAt = at
		}
		readings[i] = reading
	}
	if signature := strings.Join(missing, ","); signature != loggedMissing {
		loggedMissing = signature
		if len(missing) > 0 {
			logs.Warn("homeassistant.entities_missing", "count", len(missing))
		}
	}
	summary, err := core.IngestSignals(ctx, c, readings, signalSource)
	if err != nil {
		// A failure of the core, not of the connection: the next poll tries again.
		logs.Error("homeassistant.ingest_failed", err)
		summary = core.IngestSummary{}
	}
	return pollResult{Status: "ok", Read: int64(len(readings)), Missing: int64(len(missing)), Changed: summary.Changed,
		AutoCompleted: summary.AutoCompleted}, nil
}

type calendarsResult struct {
	Synced, Failed int64
	ChangedKeys    []string
}

// dateEntries are the dates of the events whose summary matches, each with the first matching summary of that day.
func dateEntries(all []haEvent, zone, summaryMatch string) ([]core.ExternalDateEntry, error) {
	// What the app wrote into the calendar itself (calendar targets) is not a date somebody planned.
	events := []haEvent{}
	for _, e := range all {
		if e.Description == nil || core.ParseMarker(*e.Description) == "" {
			events = append(events, e)
		}
	}
	matches, err := summaryMatcher(summaryMatch)
	if err != nil {
		return nil, err
	}
	titles := map[string]string{}
	for _, e := range events {
		if !matches(e.Summary) {
			continue
		}
		days, err := eventDates([]haEvent{e}, zone, "")
		if err != nil {
			return nil, err
		}
		for _, day := range days {
			if _, there := titles[day]; !there {
				titles[day] = e.Summary
			}
		}
	}
	days, err := eventDates(events, zone, summaryMatch)
	if err != nil {
		return nil, err
	}
	out := make([]core.ExternalDateEntry, len(days))
	for i, day := range days {
		out[i] = core.ExternalDateEntry{Date: day, Title: new(titles[day])}
	}
	return out, nil
}

// syncCalendars reads the next 60 days of every watched calendar subscription and replaces its stored dates. A calendar
// that fails keeps its old ones. With maxAge above 0, subscriptions that have dates and were read less than that ago are
// left alone. lastSynced remembers when each was read.
func syncCalendars(ctx context.Context, c *app.Ctx, lastSynced map[string]int64, maxAge int64, ignoreBackoff bool) (calendarsResult, error) {
	result := calendarsResult{ChangedKeys: []string{}}
	conn, err := householdConnection(c)
	if err != nil || conn == nil || !ignoreBackoff && !core.DueForAttempt(*conn, c.Now, 0) {
		return result, err
	}
	needs, err := core.WatchedEntities(c)
	if err != nil || len(needs.Calendars) == 0 {
		return result, err
	}
	h, err := connect(c, *conn)
	if err != nil {
		return result, err
	}
	zone := config.TimeZone()
	from, to := c.Now-dates.DayMS, c.Now+calendarHorizonDays*dates.DayMS
	for _, calendar := range needs.Calendars {
		if last, read := lastSynced[calendar.Key]; maxAge > 0 && read && c.Now-last < maxAge {
			has, err := core.HasExternalDates(c, calendar.Key)
			if err != nil {
				return result, err
			}
			if has {
				continue
			}
		}
		changed, err := syncCalendar(ctx, c, h, calendar, zone, from, to)
		if err != nil {
			result.Failed++
			logs.Failed("homeassistant.calendar_failed", "code", errorCode(err))
			continue
		}
		if changed {
			result.ChangedKeys = append(result.ChangedKeys, calendar.Key)
		}
		if lastSynced != nil {
			lastSynced[calendar.Key] = c.Now
		}
		result.Synced++
	}
	_, err = core.AfterCalendarSync(ctx, c, result.ChangedKeys)
	return result, err
}

func syncCalendar(ctx context.Context, c *app.Ctx, h client, calendar core.CalendarNeed, zone string, from, to int64) (bool, error) {
	if !strings.HasPrefix(calendar.EntityID, "calendar.") || !entityIDRe.MatchString(calendar.EntityID) {
		return false, inputError("not a calendar entity")
	}
	events, err := h.events(ctx, calendar.EntityID, from, to)
	if err != nil {
		return false, err
	}
	match := ""
	if calendar.SummaryMatch != nil {
		match = *calendar.SummaryMatch
	}
	entries, err := dateEntries(events, zone, match)
	if err != nil {
		return false, err
	}
	return core.ReplaceExternalDates(c, calendar.Key, entries)
}
