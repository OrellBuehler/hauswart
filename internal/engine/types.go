// Package engine works out when tasks are due. It is pure: what it needs (completions, readings, the date) is passed in,
// and it never reads the clock.
package engine

import (
	"math"
	"slices"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

type (
	Trigger  = contract.Trigger
	Due      = contract.DueResult
	Estimate = contract.Estimate
	Progress = contract.Progress
)

type Completion struct {
	ID            string   `json:"id"`
	CompletedAt   int64    `json:"completedAt"`
	CompletedDate string   `json:"completedDate"`
	UserID        *string  `json:"userId"`
	Kind          string   `json:"kind"`
	CounterValue  *float64 `json:"counterValue"`
	OccurrenceKey *string  `json:"occurrenceKey"`
}

// Signal is the last reading of something outside. Source `manual` is a reading a person typed in, which never goes stale.
type Signal struct {
	Numeric   *float64 `json:"numeric"`
	Text      *string  `json:"text"`
	ChangedAt int64    `json:"changedAt"`
	SeenAt    int64    `json:"seenAt"`
	Source    string   `json:"source"`
}

type Sample struct {
	At    int64   `json:"at"`
	Value float64 `json:"value"`
}

// State is what the evaluator keeps between two runs.
type State struct {
	CounterBaseline *float64 `json:"counterBaseline"`
	ActiveSince     *int64   `json:"activeSince"`
	DueSince        *int64   `json:"dueSince"`
}

type Input struct {
	Trigger       Trigger             `json:"trigger"`
	Completions   []Completion        `json:"completions"`
	Signals       map[string]Signal   `json:"signals"`
	Samples       map[string][]Sample `json:"samples"`
	ExternalDates map[string][]string `json:"externalDates"`
	State         State               `json:"state"`
	Today         string              `json:"today"`
	Now           int64               `json:"now"`
	TZ            string              `json:"tz"`
	// StartedOn is the day the task came into being; the time half of `orEvery` counts from here until the first
	// completion. "" means today.
	StartedOn string `json:"startedOn"`
	GraceDays int64  `json:"graceDays"`
	// DueSoonDays defaults to DefaultDueSoonDays.
	DueSoonDays  *int64  `json:"dueSoonDays"`
	SnoozedUntil *string `json:"snoozedUntil"`
}

const (
	DefaultDueSoonDays = 7
	SignalStaleMS      = 24 * 60 * 60 * 1000
	ManualSource       = "manual"
)

func finite(v *float64) bool { return v != nil && !math.IsNaN(*v) && !math.IsInf(*v, 0) }

func (in *Input) statusFor(due string) string {
	return statusFor(due, in.Today, in.GraceDays, *in.DueSoonDays)
}

func statusFor(due, today string, graceDays, soonDays int64) string {
	switch {
	case today > dates.AddDays(due, int(graceDays)):
		return "overdue"
	case today >= due:
		return "due"
	case int64(dates.DiffDays(due, today)) <= soonDays:
		return "open"
	}
	return "ok"
}

func (in *Input) dated(due, kind, key string, reasons ...string) Due {
	if reasons == nil {
		reasons = []string{}
	}
	return Due{Status: in.statusFor(due), DueDate: &due, DueKind: kind, OccurrenceKey: key, Reasons: reasons}
}

func undated(status, key string, reasons ...string) Due {
	if reasons == nil {
		reasons = []string{}
	}
	return Due{Status: status, DueKind: "none", OccurrenceKey: key, Reasons: reasons}
}

func latestByDate(completions []Completion) *Completion {
	var best *Completion
	for i := range completions {
		c := &completions[i]
		if best == nil || c.CompletedDate > best.CompletedDate ||
			c.CompletedDate == best.CompletedDate && c.CompletedAt > best.CompletedAt {
			best = c
		}
	}
	return best
}

func latestByInstant(completions []Completion) *Completion {
	var best *Completion
	for i := range completions {
		if c := &completions[i]; best == nil || c.CompletedAt > best.CompletedAt {
			best = c
		}
	}
	return best
}

// Fresh says whether a reading is recent enough to act on: seen within the last day or typed in by a person.
func (s Signal) Fresh(now int64) bool {
	return s.Source == ManualSource || now-s.SeenAt <= SignalStaleMS
}

// lookup is the reading, or the reason there is none to use.
func (in *Input) lookup(entityID string, numeric bool) (*Signal, string) {
	s, ok := in.Signals[entityID]
	if !ok || !finite(s.Numeric) && (numeric || s.Text == nil || *s.Text == "") {
		return nil, "signal_missing"
	}
	if !s.Fresh(in.Now) {
		return nil, "signal_stale"
	}
	return &s, ""
}

// Evaluate says when the task is due.
func Evaluate(in Input) Due {
	if in.DueSoonDays == nil {
		soon := int64(DefaultDueSoonDays)
		in.DueSoonDays = &soon
	}
	if in.StartedOn == "" {
		in.StartedOn = in.Today
	}
	due := in.dispatch()
	if in.SnoozedUntil != nil && *in.SnoozedUntil > in.Today && slices.Contains([]string{"open", "due", "overdue"}, due.Status) {
		due.Status = "snoozed"
		due.Reasons = append(due.Reasons, "snoozed")
	}
	return due
}

func (in *Input) dispatch() Due {
	switch in.Trigger.Type {
	case "interval":
		return in.interval()
	case "calendar":
		return in.calendar()
	case "min_per_period":
		return in.minPerPeriod()
	case "counter_delta":
		return in.counterDelta()
	case "state_condition":
		return in.stateCondition()
	case "ha_calendar":
		return in.externalCalendar()
	case "one_off":
		return in.oneOff()
	case "kept_bill":
		return in.bill()
	case "warranty":
		return in.warranty()
	}
	panic("unknown trigger type " + in.Trigger.Type)
}

func (in *Input) oneOff() Due {
	date := *in.Trigger.Date
	switch {
	case slices.ContainsFunc(in.Completions, func(c Completion) bool { return c.Kind == "done" }):
		return undated("ok", date, "completed")
	case len(in.Completions) > 0:
		return undated("ok", date, "skipped")
	}
	return in.dated(date, "exact", date)
}

func (in *Input) bill() Due {
	t := in.Trigger
	key := "bill:" + *t.BillID
	switch *t.Status {
	case "paid":
		return undated("ok", key, "completed")
	case "cancelled":
		return undated("ok", key, "completed", "bill_cancelled")
	}
	reason := ""
	for _, c := range in.Completions {
		if c.OccurrenceKey != nil && *c.OccurrenceKey == key {
			if c.Kind == "done" {
				reason = "completed"
			} else if reason == "" {
				reason = "skipped"
			}
		}
	}
	if reason != "" {
		return undated("ok", key, reason)
	}
	due := in.dated(*t.DueDate, "deadline", key)
	if *t.Status == "overdue" && in.Today > *t.DueDate {
		due.Status = "overdue"
		due.Reasons = append(due.Reasons, "bill_overdue")
	}
	return due
}

const (
	warrantyLeadDays         = 30
	warrantyArchiveAfterDays = 30
)

func (in *Input) warranty() Due {
	t := in.Trigger
	date := *t.Until
	if t.ExtendedUntil != nil {
		date = max(date, *t.ExtendedUntil)
	}
	key := "w:" + date
	if slices.ContainsFunc(in.Completions, func(c Completion) bool { return c.OccurrenceKey != nil && *c.OccurrenceKey == key }) {
		return undated("ok", key, "completed")
	}
	reasons := []string{}
	if in.Today > date {
		reasons = append(reasons, "warranty_expired")
	}
	if in.Today > dates.AddDays(date, warrantyArchiveAfterDays) {
		reasons = append(reasons, "expired_archive")
	}
	lead := int64(warrantyLeadDays)
	if t.LeadDays != nil {
		lead = *t.LeadDays
	}
	due := in.dated(date, "deadline", key, reasons...)
	due.Status = statusFor(date, in.Today, in.GraceDays, lead)
	return due
}

// ExternalKey names the dates of an outside calendar a trigger looks at.
func ExternalKey(entityID string, summaryMatch *string) string {
	if summaryMatch == nil {
		return entityID + "#"
	}
	return entityID + "#" + *summaryMatch
}

const earlyAttributionDays = 7

func (in *Input) externalCalendar() Due {
	t := in.Trigger
	events := slices.DeleteFunc(slices.Clone(in.ExternalDates[ExternalKey(*t.EntityID, t.SummaryMatch)]),
		func(d string) bool { return !dates.IsValid(d) })
	slices.Sort(events)
	events = slices.Compact(events)
	type occurrence struct{ event, due string }
	var occurrences []occurrence
	for _, event := range events {
		o := occurrence{event, dates.AddDays(event, int(*t.OffsetDays))}
		if max(o.event, o.due) >= in.Today {
			occurrences = append(occurrences, o)
		}
	}
	if len(occurrences) == 0 {
		return undated("unknown", "none", "no_upcoming_events")
	}
	satisfied := map[string]bool{}
	for _, c := range in.Completions {
		if c.OccurrenceKey != nil && slices.Contains(events, *c.OccurrenceKey) {
			satisfied[*c.OccurrenceKey] = true
			continue
		}
		for _, o := range occurrences {
			if max(o.event, o.due) >= c.CompletedDate && dates.DiffDays(o.due, c.CompletedDate) <= earlyAttributionDays {
				satisfied[o.event] = true
				break
			}
		}
	}
	for _, o := range occurrences {
		if !satisfied[o.event] {
			return in.dated(o.due, "exact", o.event)
		}
	}
	return undated("ok", "none", "completed")
}

const defaultRemindFraction = 0.6

func periodBounds(period, date string) (start, end string) {
	switch period {
	case "week":
		return dates.ISOWeekStart(date), dates.ISOWeekEnd(date)
	case "month":
		return dates.MonthStart(date), dates.MonthEnd(date)
	case "quarter":
		return dates.QuarterStart(date), dates.QuarterEnd(date)
	}
	return dates.YearStart(date), dates.YearEnd(date)
}

func (in *Input) minPerPeriod() Due {
	t := in.Trigger
	start, end := periodBounds(*t.Period, in.Today)
	countIn := func(from, to string) (n int64) {
		for _, c := range in.Completions {
			if c.Kind == "done" && c.CompletedDate >= from && c.CompletedDate <= to {
				n++
			}
		}
		return n
	}
	reasons := []string{}
	before, beforeEnd := periodBounds(*t.Period, dates.AddDays(start, -1))
	if t.StartDate != nil && *t.StartDate <= before && countIn(before, beforeEnd) < *t.Count {
		reasons = append(reasons, "missed_previous_period")
	}
	done := countIn(start, end)
	if done >= *t.Count {
		next := dates.AddDays(end, 1)
		_, nextEnd := periodBounds(*t.Period, next)
		return Due{Status: "ok", DueDate: &nextEnd, DueKind: "deadline", WindowStart: &next, OccurrenceKey: "p:" + next,
			Reasons: append(reasons, "period_satisfied")}
	}
	fraction := defaultRemindFraction
	if t.RemindFromFraction != nil {
		fraction = *t.RemindFromFraction
	}
	length := dates.DiffDays(end, start) + 1
	status := "open"
	if in.Today >= dates.AddDays(start, int(math.Floor(fraction*float64(length)))) {
		status = "due"
	}
	return Due{Status: status, DueDate: &end, DueKind: "deadline", WindowStart: &start, OccurrenceKey: "p:" + start,
		Progress: &Progress{Current: float64(done), Target: float64(*t.Count)}, Reasons: reasons}
}
