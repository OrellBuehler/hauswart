package vehicles

import (
	"cmp"
	"fmt"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
)

// Reading is an odometer value of a day.
type Reading struct {
	Date  string  `json:"date"`
	Value float64 `json:"value"`
}

type segment struct {
	// first and last day (day numbers) the distance is spread over
	first, last int
	distance    float64
}

// segments spreads the distance between two readings evenly over the days after the first up to and including the day of
// the second. A reading lower than the one before (a replaced instrument cluster) adds nothing.
func segments(readings []Reading) []segment {
	sorted := slices.Clone(readings)
	slices.SortStableFunc(sorted, func(a, b Reading) int { return cmp.Compare(a.Date, b.Date) })
	var out []segment
	for i := 1; i < len(sorted); i++ {
		before, after := sorted[i-1], sorted[i]
		distance := max(0, after.Value-before.Value)
		if distance == 0 {
			continue
		}
		last := dates.DayNumber(after.Date)
		out = append(out, segment{min(last, dates.DayNumber(before.Date)+1), last, distance})
	}
	return out
}

func within(all []segment, from, to string) float64 {
	a, b := dates.DayNumber(from), dates.DayNumber(to)
	total := 0.0
	for _, s := range all {
		if overlap := min(b, s.last) - max(a, s.first) + 1; overlap > 0 {
			total += s.distance * float64(overlap) / float64(s.last-s.first+1)
		}
	}
	return total
}

// DistanceBetween is how far the vehicle was driven between two days (both included). Nothing before the first or after
// the last reading.
func DistanceBetween(readings []Reading, from, to string) float64 {
	return within(segments(readings), from, to)
}

type MonthDistance struct {
	Month    string  `json:"month"`
	Distance float64 `json:"distance"`
}

// DistanceByMonth is the distance per month (`YYYY-MM`), in the order given.
func DistanceByMonth(readings []Reading, months []string) []MonthDistance {
	all := segments(readings)
	out := make([]MonthDistance, len(months))
	for i, month := range months {
		out[i] = MonthDistance{month, within(all, month+"-01", dates.MonthEnd(month+"-01"))}
	}
	return out
}

// MonthsBetween are the months from the one of from to the one of to, both included.
func MonthsBetween(from, to string) []string {
	number := func(s string, start, end int) int {
		n, _ := strconv.Atoi(s[start:end])
		return n
	}
	year, month := number(from, 0, 4), number(from, 5, 7)
	lastYear, lastMonth := number(to, 0, 4), number(to, 5, 7)
	out := []string{}
	for year < lastYear || year == lastYear && month <= lastMonth {
		out = append(out, fmt.Sprintf("%04d-%02d", year, month))
		if month++; month > 12 {
			month, year = 1, year+1
		}
	}
	return out
}

// Round1 rounds to one decimal, which is as exact as an odometer is.
func Round1(value float64) float64 { return js.Round(value*10) / 10 }
