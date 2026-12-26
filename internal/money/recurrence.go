package money

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// Rule is the rule of a recurring cost: an occurrence every Interval months, quarters or years, counted from the month
// of StartDate, on DayOfMonth (the end of a shorter month). Occurrences are counted from the start month, never from
// the previous one, so the 31st comes back after a short February.
type Rule struct {
	Frequency  string  `json:"frequency"`
	Interval   int     `json:"interval"`
	DayOfMonth int     `json:"dayOfMonth"`
	StartDate  string  `json:"startDate"`
	EndDate    *string `json:"endDate"`
}

func monthIndex(date string) int {
	year, month, _ := dates.Parse(date)
	return year*12 + month - 1
}

func (r Rule) step() int {
	months := 1
	switch r.Frequency {
	case contract.CostRecurrenceFrequencyQuarterly:
		months = 3
	case contract.CostRecurrenceFrequencyYearly:
		months = 12
	}
	return months * r.Interval
}

func (r Rule) occurrence(k int) string {
	total := monthIndex(r.StartDate) + k*r.step()
	year, month := total/12, total%12+1
	return dates.Format(year, month, min(r.DayOfMonth, dates.DaysInMonth(year, month)))
}

// NextAfter is the first occurrence strictly after `after`, never before the start date; nil past the end date.
func (r Rule) NextAfter(after string) *string {
	after = max(after, dates.AddDays(r.StartDate, -1))
	k := max(0, (monthIndex(after)-monthIndex(r.StartDate))/r.step())
	for r.occurrence(k) <= after {
		k++
	}
	next := r.occurrence(k)
	if r.EndDate != nil && next > *r.EndDate {
		return nil
	}
	return &next
}

// First is the first occurrence of the series: on or after the start date.
func (r Rule) First() *string { return r.NextOnOrAfter(r.StartDate) }

// NextOnOrAfter is the first occurrence on or after `from`; nil once the series is over.
func (r Rule) NextOnOrAfter(from string) *string { return r.NextAfter(dates.AddDays(from, -1)) }
