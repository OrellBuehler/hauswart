package engine

import (
	"math"
	"slices"

	"github.com/orellbuehler/hauswart/internal/dates"
)

// maxProjected caps what a daily task gives for a year.
const maxProjected = 400

// Project is every day the task comes due from today until the day given, as far as it can be foreseen, when each time
// is done on its day. What is late counts once, today. A task that waits for something nobody can foresee has its next
// date only, or none.
func Project(in Input, until string) []string {
	due := Evaluate(in)
	shown := ShownDate(due)
	if shown == nil {
		return nil
	}
	first := max(*shown, in.Today)
	if due.Status == "snoozed" {
		first = max(first, *in.SnoozedUntil)
	}
	t := &in.Trigger
	var out []string
	add := func(date string) bool {
		if date > until || len(out) >= maxProjected {
			return false
		}
		if len(out) == 0 || date > out[len(out)-1] {
			out = append(out, date)
		}
		return true
	}
	// repeat adds the first date and then what next makes of the one before.
	repeat := func(next func(string) string) {
		for date := first; add(date); {
			following := next(date)
			if following <= date {
				return
			}
			date = following
		}
	}

	switch t.Type {
	case "interval":
		if *t.Anchor == "completion" {
			repeat(func(date string) string {
				next, _ := nextFrom(t, date)
				return next
			})
			break
		}
		s := &schedule{t: t, chain: []string{*t.StartDate}}
		add(first)
		for k := s.floor(max(*due.DueDate, in.Today)) + 1; k < maxChain && add(max(first, s.at(k))); k++ {
		}
	case "calendar":
		add(first)
		for _, date := range CalendarOccurrences(t, until) {
			if date > max(*due.DueDate, in.Today) && !add(max(first, date)) {
				break
			}
		}
	case "min_per_period":
		in.projectPeriods(add)
	case "ha_calendar":
		for range maxProjected {
			if !add(max(first, *due.DueDate)) {
				break
			}
			in.Completions = append(slices.Clone(in.Completions), Completion{Kind: "done", CompletedDate: *due.DueDate, OccurrenceKey: &due.OccurrenceKey})
			if due = Evaluate(in); due.DueDate == nil {
				break
			}
		}
	case "counter_delta":
		cycle := in.cycleDays()
		repeat(func(date string) string {
			next := ""
			if cycle > 0 {
				next = dates.AddDays(date, cycle)
			}
			if t.OrEvery != nil {
				if limit := AddInterval(date, t.OrEvery.Every, t.OrEvery.Unit); next == "" || limit < next {
					next = limit
				}
			}
			return next
		})
	default:
		add(first)
	}
	return out
}

// projectPeriods spreads the times a period asks for evenly over it, and those still open over what is left of the current one.
func (in *Input) projectPeriods(add func(string) bool) {
	t := &in.Trigger
	start, end := periodBounds(*t.Period, in.Today)
	from, open := in.Today, *t.Count
	for _, c := range in.Completions {
		if c.Kind == "done" && c.CompletedDate >= start && c.CompletedDate <= end {
			open--
		}
	}
	for {
		days := int64(dates.DiffDays(end, from))
		for i := int64(1); i <= open; i++ {
			if !add(dates.AddDays(from, int(days*i/open))) {
				return
			}
		}
		from = dates.AddDays(end, 1)
		_, end = periodBounds(*t.Period, from)
		open = *t.Count
	}
}

// cycleDays is how long the counter takes for its threshold, 0 when nothing says so.
func (in *Input) cycleDays() int {
	t := in.Trigger
	windows := estimateWindows
	if in.Signals[*t.EntityID].Source == ManualSource {
		windows = sparseWindows
	}
	if trend, ok := trendOf(sinceLastReset(in.Samples[*t.EntityID]), in.Today, in.TZ, windows); ok && trend.perDay > 1e-9 {
		return int(max(1, min(maxChain, math.Ceil(*t.Threshold/trend.perDay))))
	}
	last := latestByDate(slices.DeleteFunc(slices.Clone(in.Completions), func(c Completion) bool { return c.Kind != "done" }))
	if guess := estimateFromCompletions(in.Completions); guess != nil {
		return dates.DiffDays(guess.Date, last.CompletedDate)
	}
	return 0
}
