// Package ical writes iCalendar feeds (RFC 5545).
//
// Events are all-day events (DTSTART;VALUE=DATE, DTEND exclusive) or timed events in UTC: an instant needs no VTIMEZONE
// block and no client has to guess what a local time meant on the night the clocks change.
//
// All-day events have no clock time, so a client resolves a relative trigger from local midnight of the event's first
// day: an alarm at 18:00 the day before is -PT6H, computed on the real instants in the zone, so a DST change between
// the alarm and midnight is accounted for. An absolute trigger would break when the event is edited elsewhere and some
// clients ignore it for all-day events. A timed event has an exact start, so its trigger is relative to that, and an
// alarm that would ring after the event has started is left out.
package ical

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
)

const maxDaysBefore = 365

// Alarm is a reminder at the wall-clock time `HH:MM` in the zone, DaysBefore days before the day of the event; without
// a Time it rings that many whole days before.
type Alarm struct {
	Time, Zone string
	DaysBefore int64
}

// Event is an all-day one with Date (and EndDate, the day after the last one, "" for a single day) or a timed one with
// the instants StartsAt and EndsAt in ms.
type Event struct {
	UID              string
	Date, EndDate    string
	StartsAt, EndsAt int64

	Summary, Description, Location, URL string
	// Status is CONFIRMED (also when "") or TENTATIVE.
	Status string
	// Busy shows as busy; the default is free, which suits all-day reminders.
	Busy                   bool
	Sequence, LastModified *int64
	Alarm                  *Alarm
	Categories             []string
}

type Calendar struct {
	Name, ProdID string
	Events       []Event
	// RefreshHours is the refresh interval suggested to clients, 12 when 0.
	RefreshHours float64
	// Now is the DTSTAMP of events without LastModified: a stable value keeps the output, and so the ETag, stable.
	Now int64
}

var textEscaper = strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\r\n", `\n`, "\r", `\n`, "\n", `\n`)

func isControl(r rune) bool { return r < 0x20 && r != '\t' && r != '\n' && r != '\r' || r == 0x7f }

// EscapeText escapes a TEXT value and drops the other control characters.
func EscapeText(value string) string {
	return strings.Map(func(r rune) rune {
		if isControl(r) {
			return -1
		}
		return r
	}, textEscaper.Replace(value))
}

// FoldLine folds a content line to at most 75 octets per physical line, between code points only.
func FoldLine(line string) string {
	if len(line) <= 75 {
		return line
	}
	var b strings.Builder
	width := 0
	for len(line) > 0 {
		_, size := utf8.DecodeRuneInString(line)
		if width+size > 75 {
			b.WriteString("\r\n ")
			width = 1
		}
		b.WriteString(line[:size])
		width += size
		line = line[size:]
	}
	return b.String()
}

// ETag is the strong ETag of a serialized calendar.
func ETag(ics string) string { return fmt.Sprintf(`"%x"`, sha256.Sum256([]byte(ics))) }

func duration(minutes int64) string {
	if minutes == 0 {
		return "PT0S"
	}
	out := "PT"
	if minutes < 0 {
		out, minutes = "-PT", -minutes
	}
	if h := minutes / 60; h > 0 {
		out += fmt.Sprintf("%dH", h)
	}
	if m := minutes % 60; m > 0 {
		out += fmt.Sprintf("%dM", m)
	}
	return out
}

func formatDay(t time.Time) string { return fmt.Sprintf("%04d%02d%02d", t.Year(), t.Month(), t.Day()) }

func formatUTC(ms int64) (string, error) {
	if ms > 8.64e15 || ms < -8.64e15 {
		return "", errors.New("timestamp out of range")
	}
	t := time.UnixMilli(ms).UTC()
	return formatDay(t) + fmt.Sprintf("T%02d%02d%02dZ", t.Hour(), t.Minute(), t.Second()), nil
}

// day is midnight UTC of a YYYY-MM-DD date.
func day(value string) (time.Time, error) {
	if !dates.IsValid(value) || value < "0100" {
		return time.Time{}, fmt.Errorf("not a calendar date: %q", value)
	}
	y, m, d := dates.Parse(value)
	return time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC), nil
}

func offsetMinutes(zone *time.Location, ms int64) int64 {
	_, seconds := time.UnixMilli(ms).In(zone).Zone()
	return int64(js.Round(float64(seconds) / 60))
}

// instantAt is the instant of a wall-clock time on a day (midnight UTC) in the zone; a skipped time resolves forward.
func instantAt(zone *time.Location, on time.Time, hour, minute int) int64 {
	wall := on.UnixMilli() + int64(hour*60+minute)*60_000
	guess := wall - offsetMinutes(zone, wall)*60_000
	return wall - offsetMinutes(zone, guess)*60_000
}

// trigger is the trigger of an alarm on an event, "" when it would ring after a timed event has started.
func trigger(alarm Alarm, e Event, start time.Time) (string, error) {
	if alarm.DaysBefore < 0 || alarm.DaysBefore > maxDaysBefore {
		return "", fmt.Errorf("alarm days before must be 0..%d", maxDaysBefore)
	}
	if alarm.Time == "" {
		if alarm.DaysBefore == 0 {
			return "PT0S", nil
		}
		return fmt.Sprintf("-P%dD", alarm.DaysBefore), nil
	}
	if !dates.IsTime(alarm.Time) {
		return "", fmt.Errorf("alarm time: expected HH:MM, got %q", alarm.Time)
	}
	zone, err := time.LoadLocation(alarm.Zone)
	if err != nil {
		return "", fmt.Errorf("alarm zone: unknown time zone %q", alarm.Zone)
	}
	two := func(i int) int { return int(alarm.Time[i]-'0')*10 + int(alarm.Time[i+1]-'0') }
	timed := e.Date == ""
	var from int64
	if timed {
		local := time.UnixMilli(e.StartsAt + offsetMinutes(zone, e.StartsAt)*60_000).UTC()
		start = time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
		from = e.StartsAt
	} else {
		from = instantAt(zone, start, 0, 0)
	}
	at := instantAt(zone, start.AddDate(0, 0, -int(alarm.DaysBefore)), two(0), two(3))
	if timed && at > from {
		return "", nil
	}
	return duration(int64(js.Round(float64(at-from) / 60_000))), nil
}

func plain(value, label string) error {
	if value == "" || strings.ContainsFunc(value, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		return fmt.Errorf("%s must be a line of text", label)
	}
	return nil
}

// href is the address as a URL parser writes it: absolute, the host in lower case, non-ASCII percent-encoded.
func href(value string) (string, error) {
	u, err := url.Parse(value)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", errors.New("url is not a valid absolute url")
	}
	u.Host = strings.ToLower(u.Host)
	switch u.Scheme {
	case "http":
		u.Host = strings.TrimSuffix(u.Host, ":80")
	case "https":
		u.Host = strings.TrimSuffix(u.Host, ":443")
	}
	if u.Path == "" {
		u.Path = "/"
	}
	return u.String(), nil
}

func (e Event) lines(now int64, add func(...string)) error {
	if err := plain(e.UID, "uid"); err != nil {
		return err
	}
	if js.Trim(e.Summary) == "" {
		return errors.New("summary must not be empty")
	}
	stamped := now
	if e.LastModified != nil {
		stamped = *e.LastModified
	}
	stamp, err := formatUTC(stamped)
	if err != nil {
		return err
	}
	add("BEGIN:VEVENT", "UID:"+EscapeText(e.UID), "DTSTAMP:"+stamp)
	var start time.Time
	if e.Date == "" {
		if e.EndsAt <= e.StartsAt {
			return errors.New("the end must be after the start")
		}
		from, err := formatUTC(e.StartsAt)
		if err != nil {
			return err
		}
		to, err := formatUTC(e.EndsAt)
		if err != nil {
			return err
		}
		add("DTSTART:"+from, "DTEND:"+to)
	} else {
		if start, err = day(e.Date); err != nil {
			return err
		}
		end := start.AddDate(0, 0, 1)
		if e.EndDate != "" {
			if end, err = day(e.EndDate); err != nil {
				return err
			}
			if !end.After(start) {
				return errors.New("the end date must be after the start date (exclusive end)")
			}
		}
		add("DTSTART;VALUE=DATE:"+formatDay(start), "DTEND;VALUE=DATE:"+formatDay(end))
	}
	add("SUMMARY:" + EscapeText(e.Summary))
	if e.Description != "" {
		add("DESCRIPTION:" + EscapeText(e.Description))
	}
	if e.Location != "" {
		add("LOCATION:" + EscapeText(e.Location))
	}
	if e.URL != "" {
		address, err := href(e.URL)
		if err != nil {
			return err
		}
		add("URL:" + address)
	}
	if len(e.Categories) > 0 {
		escaped := make([]string, len(e.Categories))
		for i, category := range e.Categories {
			escaped[i] = EscapeText(category)
		}
		add("CATEGORIES:" + strings.Join(escaped, ","))
	}
	status := e.Status
	if status == "" {
		status = "CONFIRMED"
	}
	add("STATUS:" + status)
	if e.Sequence != nil {
		if *e.Sequence < 0 {
			return errors.New("sequence must not be negative")
		}
		add(fmt.Sprintf("SEQUENCE:%d", *e.Sequence))
	}
	if e.Busy {
		add("TRANSP:OPAQUE")
	} else {
		add("TRANSP:TRANSPARENT")
	}
	if e.LastModified != nil {
		add("LAST-MODIFIED:" + stamp)
	}
	if e.Alarm != nil {
		at, err := trigger(*e.Alarm, e, start)
		if err != nil {
			return err
		}
		if at != "" {
			add("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:"+EscapeText(e.Summary), "TRIGGER:"+at, "END:VALARM")
		}
	}
	add("END:VEVENT")
	return nil
}

// Build writes the calendar. Invalid input is an error: it comes from validated rows, so it is a bug.
func Build(cal Calendar) (string, error) {
	hours := cal.RefreshHours
	if hours == 0 {
		hours = 12
	}
	if math.IsNaN(hours) || hours <= 0 || hours > 24*31 {
		return "", errors.New("the refresh interval must be a positive number of hours (at most 744)")
	}
	if err := plain(cal.ProdID, "prodId"); err != nil {
		return "", err
	}
	if js.Trim(cal.Name) == "" {
		return "", errors.New("the calendar name must not be empty")
	}
	var b strings.Builder
	add := func(lines ...string) {
		for _, line := range lines {
			b.WriteString(FoldLine(line))
			b.WriteString("\r\n")
		}
	}
	refresh := duration(int64(js.Round(hours * 60)))
	add("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:"+EscapeText(cal.ProdID), "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
		"X-WR-CALNAME:"+EscapeText(cal.Name), "NAME:"+EscapeText(cal.Name),
		"REFRESH-INTERVAL;VALUE=DURATION:"+refresh, "X-PUBLISHED-TTL:"+refresh)
	seen := map[string]bool{}
	for _, e := range cal.Events {
		if seen[e.UID] {
			return "", fmt.Errorf("duplicate uid %q", e.UID)
		}
		seen[e.UID] = true
		if err := e.lines(cal.Now, add); err != nil {
			return "", err
		}
	}
	add("END:VCALENDAR")
	return b.String(), nil
}
