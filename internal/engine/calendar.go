package engine

import (
	"math"
	"slices"

	"github.com/orellbuehler/hauswart/internal/dates"
)

const (
	maxPeriods      = 20_000
	lookbackPeriods = 3
)

var calendarSpans = []int{120, 450, 1600, 6000}

func sortedUnique(values []int64) []int64 {
	out := slices.Sorted(slices.Values(values))
	return slices.Compact(out)
}

func monthDates(t *Trigger, year, month, startDay int) []string {
	if t.Nth != nil {
		weekdays := t.ByWeekday
		if weekdays == nil {
			weekdays = []int64{int64(dates.Weekday(*t.StartDate))}
		}
		var out []string
		for _, wd := range weekdays {
			if d := dates.NthWeekdayOfMonth(year, month, int(wd), int(*t.Nth)); d != "" {
				out = append(out, d)
			}
		}
		slices.Sort(out)
		return slices.Compact(out)
	}
	last := dates.DaysInMonth(year, month)
	day := min(startDay, last)
	if t.ByMonthDay != nil {
		if day = int(*t.ByMonthDay); day > 0 {
			day = min(day, last)
		} else {
			day += last + 1
		}
	}
	if day < 1 {
		return nil
	}
	return []string{dates.Format(year, month, day)}
}

func periodStart(t *Trigger, k int) string {
	n := int(*t.Interval) * k
	switch *t.Freq {
	case "weekly":
		return dates.AddDays(dates.ISOWeekStart(*t.StartDate), 7*n)
	case "monthly":
		return dates.AddMonths(dates.MonthStart(*t.StartDate), n)
	}
	return dates.YearStart(dates.AddYears(*t.StartDate, n))
}

func periodOccurrences(t *Trigger, k int) []string {
	start := periodStart(t, k)
	var out []string
	if *t.Freq == "weekly" {
		weekdays := t.ByWeekday
		if weekdays == nil {
			weekdays = []int64{int64(dates.Weekday(*t.StartDate))}
		}
		for _, wd := range sortedUnique(weekdays) {
			out = append(out, dates.AddDays(start, int(wd)-1))
		}
		return out
	}
	_, startMonth, startDay := dates.Parse(*t.StartDate)
	year, month, _ := dates.Parse(start)
	if *t.Freq == "monthly" {
		return monthDates(t, year, month, startDay)
	}
	months := t.ByMonth
	if months == nil {
		months = []int64{int64(startMonth)}
	}
	for _, m := range sortedUnique(months) {
		out = append(out, monthDates(t, year, int(m), startDay)...)
	}
	return out
}

// CalendarOccurrences are the dates of a calendar rule from its start up to and including until, in order.
func CalendarOccurrences(t *Trigger, until string) []string {
	var out []string
	for k := range maxPeriods {
		if periodStart(t, k) > until {
			break
		}
		for _, date := range periodOccurrences(t, k) {
			if date < *t.StartDate || date > until {
				continue
			}
			if *t.Freq != "yearly" && t.ByMonth != nil {
				if _, month, _ := dates.Parse(date); !slices.Contains(t.ByMonth, int64(month)) {
					continue
				}
			}
			out = append(out, date)
		}
	}
	return out
}

// earlyWindow is how many days before an occurrence a completion counts for it.
func earlyWindow(t *Trigger, occurrences []string) int {
	if t.EarlyDays != nil {
		return int(*t.EarlyDays)
	}
	gap := math.MaxInt
	for i := 1; i < len(occurrences); i++ {
		gap = min(gap, dates.DiffDays(occurrences[i], occurrences[i-1]))
	}
	if gap == math.MaxInt {
		gap = 7
	}
	return min(7, int(math.Floor(float64(gap)/2)))
}

func (in *Input) calendar() Due {
	t := &in.Trigger
	var occurrences []string
	for _, span := range calendarSpans {
		occurrences = CalendarOccurrences(t, dates.AddDays(max(in.Today, *t.StartDate), span))
		upcoming := 0
		for _, d := range occurrences {
			if d > in.Today {
				upcoming++
			}
		}
		if upcoming >= 2 {
			break
		}
	}
	if len(occurrences) == 0 {
		return undated("unknown", "none", "no_occurrences")
	}

	early := earlyWindow(t, occurrences)
	satisfied := make([]bool, len(occurrences))
	for _, c := range in.Completions {
		if c.OccurrenceKey != nil {
			if i := slices.Index(occurrences, *c.OccurrenceKey); i >= 0 {
				satisfied[i] = true
				continue
			}
		}
		// The last occurrence whose window has begun.
		i, exact := slices.BinarySearch(occurrences, dates.AddDays(c.CompletedDate, early))
		if exact {
			i++
		}
		if i > 0 {
			satisfied[i-1] = true
		}
	}

	back := -lookbackPeriods * int(*t.Interval)
	var since string
	switch *t.Freq {
	case "weekly":
		since = dates.AddDays(in.Today, 7*back)
	case "monthly":
		since = dates.AddMonths(in.Today, back)
	default:
		since = dates.AddYears(in.Today, back)
	}
	missed := int64(0)
	for i, date := range occurrences {
		if satisfied[i] {
			continue
		}
		if date < since {
			missed++
			continue
		}
		reasons := []string{}
		if len(in.Completions) == 0 {
			reasons = append(reasons, "never_completed")
		}
		if missed > 0 {
			reasons = append(reasons, "missed_occurrences")
		}
		due := in.dated(date, "exact", date, reasons...)
		if missed > 0 {
			due.MissedCount = &missed
		}
		return due
	}
	return undated("unknown", "none", "no_occurrences")
}
