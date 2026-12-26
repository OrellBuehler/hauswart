package core

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// Calendar sync writes what lies this many days back and ahead; the rest comes into view as time passes.
	syncPastDays   = 31
	syncFutureDays = 400
	// Events are read a little wider, so a written one is found wherever the zone put it.
	syncReadMarginDays = 2
)

// desiredItem is an item that is to be in a calendar, with the name of its source and a fingerprint of everything that
// is written.
type desiredItem struct {
	CalendarItem
	Kind        string `json:"kind"`
	ItemID      string `json:"itemId"`
	InstanceKey string `json:"instanceKey"`
	// Hash changes whenever anything the calendar shows or keeps changes.
	Hash string `json:"hash"`
}

// itemSettings is the part of a target that decides which items it wants.
type itemSettings struct {
	Config contract.CalendarTargetConfig
	// UserID is whose `mine` it is; nil for household targets, which see everything.
	UserID *string
	// Alarms: the calendar keeps reminders. Without, items carry none, so a reminder a target asks for changes nothing
	// that is written.
	Alarms bool
	// Fingerprint is what the provider adds to an item; part of every item's hash.
	Fingerprint string
}

// itemSettingsOf are the settings of a stored target, with what its calendar could do when it was last opened.
func itemSettingsOf(c *app.Ctx, t row.CalendarTarget) (out itemSettings, err error) {
	if out.Config, err = targetConfig(t); err != nil {
		return out, err
	}
	out.UserID = t.UserID
	capabilities, err := targetCapabilities(t)
	if err != nil {
		return out, err
	}
	out.Alarms = capabilities != nil && capabilities.Alarms
	provider, ok := CalendarProviders.Get(t.Provider)
	if !ok {
		return out, nil
	}
	connection, err := db.Get[row.Connection](c.DB, t.ConnectionID)
	if err != nil {
		return out, err
	}
	settings := map[string]any{}
	if connection != nil {
		if settings, err = connectionConfig(*connection); err != nil {
			return out, err
		}
	}
	out.Fingerprint = provider.Fingerprint(settings)
	return out, nil
}

// syncHorizon bounds what is written: from the first day to the first instant after the last.
func syncHorizon(now int64, zone string) (from, to int64) {
	today := dates.LocalDate(zone, now)
	return dates.ZonedInstant(dates.AddDays(today, -syncPastDays), "00:00", zone),
		dates.ZonedInstant(dates.AddDays(today, syncFutureDays+1), "00:00", zone)
}

// syncReadRange is what events are read for: the horizon and a margin on both sides.
func syncReadRange(now int64, zone string) (from, to int64) {
	from, to = syncHorizon(now, zone)
	return from - syncReadMarginDays*dates.DayMS, to + syncReadMarginDays*dates.DayMS
}

// itemBounds is the first instant of an item and the first instant after it.
func itemBounds(when ItemWhen, zone string) (from, to int64) {
	if when.AllDay {
		return dates.ZonedInstant(when.StartDate, "00:00", zone), dates.ZonedInstant(when.EndDate, "00:00", zone)
	}
	return when.StartsAt, when.EndsAt
}

// entryWhen: a target may show what only has a date at a time. A span of days and an all-day appointment stay as they
// are.
func entryWhen(e CalendarEntry, config contract.CalendarTargetConfig, zone string) ItemWhen {
	w := e.When
	if config.TimedMode != contract.CalendarTimedModeTimed || !w.AllDay ||
		e.Kind == contract.CalendarItemKindAppointments || w.EndDate != dates.AddDays(w.StartDate, 1) {
		return w
	}
	startsAt := dates.ZonedInstant(w.StartDate, config.DueTime, zone)
	return ItemWhen{StartsAt: startsAt, EndsAt: startsAt + config.DueDurationMinutes*60_000}
}

// itemHash is a fingerprint of what is written for an item: with equal ones there is nothing to push. It is that of the
// item written as a JSON list, the same text JSON.stringify makes, so that stored links stay current.
func itemHash(item CalendarItem, fingerprint string) string {
	when := []any{"t", item.When.StartsAt, item.When.EndsAt}
	if item.When.AllDay {
		when = []any{"d", item.When.StartDate, item.When.EndDate}
	}
	canonical, err := json.Marshal([]any{item.Ref, item.Summary, item.Description, item.Location, when, item.Path,
		item.AlarmMinutes, fingerprint})
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:16])
}

// buildDesiredItems is what a target wants in its calendar now: the entries of the kinds it carries (the same reading
// the iCal feed uses) inside the horizon, with the target's prefix, timing and reminder. The entries carry titles,
// places and dates only, so neither notes nor secrets reach a calendar. Sorted by start, then name.
func buildDesiredItems(c *app.Ctx, s itemSettings) ([]desiredItem, error) {
	cfg, zone := s.Config, config.TimeZone()
	carries := func(kind string) bool { return slices.Contains(cfg.Kinds, kind) }
	from, to := syncHorizon(c.Now, zone)
	options := EntryOptions{
		Locale:       cfg.Locale,
		Scope:        cfg.Scope,
		UserID:       s.UserID,
		Tasks:        carries(contract.CalendarItemKindTaskDue),
		Preparations: carries(contract.CalendarItemKindPreparations),
		Defects:      carries(contract.CalendarItemKindDefectDeadlines),
		Warranties:   carries(contract.CalendarItemKindWarrantyEnds),
		Appointments: carries(contract.CalendarItemKindAppointments),
		Insurance:    carries(contract.CalendarItemKindInsuranceDeadlines),
	}
	if s.UserID == nil {
		options.Scope = contract.FeedScopeAll
	}
	// A defect's or policy's own entry stands for its reminder task, when that entry is carried.
	if options.Defects {
		options.SkipTaskSources = append(options.SkipTaskSources, "defect")
	}
	if options.Insurance {
		options.SkipTaskSources = append(options.SkipTaskSources, "insurance")
	}
	entries, err := readCalendarEntries(c, options)
	if err != nil {
		return nil, err
	}

	type placed struct {
		item  desiredItem
		start int64
	}
	seen := map[string]bool{}
	items := []placed{}
	for _, e := range entries {
		if !carries(e.Kind) || seen[e.UID] {
			continue
		}
		when := entryWhen(e, cfg, zone)
		start, end := itemBounds(when, zone)
		if end <= from || start >= to {
			continue
		}
		seen[e.UID] = true
		item := CalendarItem{Ref: e.UID, Summary: cfg.TitlePrefix + e.Summary, Description: e.Description,
			Location: e.Location, When: when, Path: e.Path}
		if s.Alarms && e.Alarmable {
			item.AlarmMinutes = cfg.AlarmMinutes
		}
		items = append(items, placed{desiredItem{CalendarItem: item, Kind: e.Kind, ItemID: e.ItemID,
			InstanceKey: e.Instance, Hash: itemHash(item, s.Fingerprint)}, start})
	}
	slices.SortStableFunc(items, func(a, b placed) int {
		return cmp.Or(cmp.Compare(a.start, b.start), strings.Compare(a.item.Ref, b.item.Ref))
	})
	return mapSlice(items, func(p placed) desiredItem { return p.item }), nil
}
