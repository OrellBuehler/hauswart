package engine

import (
	"github.com/orellbuehler/hauswart/internal/dates"
)

const (
	maxChain           = 50_000
	boundaryScanMonths = 13
)

// AddInterval is the date so many days, weeks, months or years later.
func AddInterval(date string, every int64, unit string) string {
	switch unit {
	case "day":
		return dates.AddDays(date, int(every))
	case "week":
		return dates.AddDays(date, int(7*every))
	case "month":
		return dates.AddMonths(date, int(every))
	}
	return dates.AddYears(date, int(every))
}

// MonthInRange: a range may go over the end of the year.
func MonthInRange(month, from, to int64) bool {
	if from <= to {
		return month >= from && month <= to
	}
	return month >= from || month <= to
}

func seasonOf(t *Trigger, month int) int {
	for i, s := range t.Seasons {
		if MonthInRange(int64(month), s.FromMonth, s.ToMonth) {
			return i
		}
	}
	return -1
}

func intervalAt(t *Trigger, date string) (every int64, unit string) {
	_, month, _ := dates.Parse(date)
	if i := seasonOf(t, month); i >= 0 {
		return t.Seasons[i].Every, t.Seasons[i].Unit
	}
	return *t.Every, *t.Unit
}

// seasonBoundary is the first day of the next month with another season, "" when there is none.
func seasonBoundary(t *Trigger, after string) string {
	year, month, _ := dates.Parse(after)
	season := seasonOf(t, month)
	for range boundaryScanMonths {
		if month++; month > 12 {
			month = 1
			year++
		}
		if seasonOf(t, month) != season {
			return dates.Format(year, month, 1)
		}
	}
	return ""
}

// nextFrom is the next due date counted from base: base plus the interval of the season active at base. A season boundary
// before that date tries again with the new season's interval; a shorter result wins, but never lands before the boundary.
func nextFrom(t *Trigger, base string) (date string, seasonal bool) {
	every, unit := intervalAt(t, base)
	date = AddInterval(base, every, unit)
	if len(t.Seasons) == 0 {
		return date, false
	}
	from := base
	for range 24 {
		boundary := seasonBoundary(t, from)
		if boundary == "" || boundary > date {
			break
		}
		every, unit := intervalAt(t, boundary)
		if earlier := max(boundary, AddInterval(base, every, unit)); earlier < date {
			date, seasonal = earlier, true
		}
		from = boundary
	}
	return date, seasonal
}

// schedule is the fixed row of due dates of a trigger anchored to the schedule.
type schedule struct {
	t     *Trigger
	chain []string
}

func (s *schedule) at(k int) string {
	if len(s.t.Seasons) == 0 {
		return AddInterval(*s.t.StartDate, int64(k)**s.t.Every, *s.t.Unit)
	}
	for len(s.chain) <= k && len(s.chain) < maxChain {
		next, _ := nextFrom(s.t, s.chain[len(s.chain)-1])
		s.chain = append(s.chain, next)
	}
	return s.chain[min(k, len(s.chain)-1)]
}

// floor is the index of the last due date on or before the date, -1 before the first.
func (s *schedule) floor(date string) int {
	start := *s.t.StartDate
	if date < start {
		return -1
	}
	k := 0
	switch unit := *s.t.Unit; {
	case len(s.t.Seasons) > 0:
	case unit == "day" || unit == "week":
		gap := int(*s.t.Every)
		if unit == "week" {
			gap *= 7
		}
		return dates.DiffDays(date, start) / gap
	default:
		ay, am, _ := dates.Parse(start)
		by, bm, _ := dates.Parse(date)
		step := int(*s.t.Every)
		if unit == "year" {
			step *= 12
		}
		k = max(0, ((by-ay)*12+bm-am)/step)
		for k > 0 && s.at(k) > date {
			k--
		}
	}
	for k+1 < maxChain && s.at(k+1) <= date {
		k++
	}
	return k
}

// windowStart: a completion from here on counts for occurrence k, half of the gap before it.
func (s *schedule) windowStart(k int) string {
	gap := 0
	if k == 0 {
		gap = dates.DiffDays(s.at(1), s.at(0))
	} else {
		gap = dates.DiffDays(s.at(k), s.at(k-1))
	}
	return dates.AddDays(s.at(k), -(gap / 2))
}

func (in *Input) interval() Due {
	t := &in.Trigger
	reasons := []string{}
	if len(in.Completions) == 0 {
		reasons = append(reasons, "never_completed")
	}
	if *t.Anchor == "completion" {
		due := *t.StartDate
		if last := latestByDate(in.Completions); last != nil {
			next, seasonal := nextFrom(t, last.CompletedDate)
			due = max(due, next)
			if seasonal {
				reasons = append(reasons, "seasonal_boundary")
			}
		}
		return in.dated(due, "exact", due, reasons...)
	}
	s := &schedule{t: t, chain: []string{*t.StartDate}}
	satisfied := -1
	for _, c := range in.Completions {
		k := -1
		if c.OccurrenceKey != nil && dates.IsValid(*c.OccurrenceKey) {
			if i := s.floor(*c.OccurrenceKey); i >= 0 && s.at(i) == *c.OccurrenceKey {
				k = i
			}
		}
		if k < 0 {
			k = s.floor(c.CompletedDate)
			if s.windowStart(k+1) <= c.CompletedDate {
				k++
			}
		}
		satisfied = max(satisfied, k)
	}
	due := s.at(satisfied + 1)
	return in.dated(due, "exact", due, reasons...)
}
