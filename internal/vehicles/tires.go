package vehicles

import (
	"cmp"
	"regexp"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
)

// treadWarningMm is the depth below which a set should be replaced soon. The legal minimum is 1.6 mm; winter tires lose
// their grip on snow well before that, summer tires on wet roads.
var treadWarningMm = map[string]float64{"summer": 3, "winter": 4, "all_season": 4}

// TreadWarning says whether the measured depth is below the limit of the season; no measurement is no warning.
func TreadWarning(season string, depthMm *float64) bool {
	return depthMm != nil && *depthMm < treadWarningMm[season]
}

// dotPattern is the DOT date code: two digits for the week (01-53), two for the year.
var dotPattern = regexp.MustCompile(`^(0[1-9]|[1-4]\d|5[0-3])(\d{2})$`)

// TireAge is how old a tire is in years, to one decimal, from its DOT code; nil without a valid code. A code in the
// future counts as new.
func TireAge(dot *string, today string) *float64 {
	if dot == nil {
		return nil
	}
	m := dotPattern.FindStringSubmatch(*dot)
	if m == nil {
		return nil
	}
	week, _ := strconv.Atoi(m[1])
	year, _ := strconv.Atoi(m[2])
	// Weeks are counted from 1 January in 7-day steps, as the code is read on the tire.
	made := dates.AddDays(dates.Format(2000+year, 1, 1), (week-1)*7)
	days := max(0, dates.DiffDays(today, made))
	return new(js.Round(float64(days)/365.25*10) / 10)
}

// TireEvent is what the distance of a set needs of one of its events.
type TireEvent struct {
	Kind     string   `json:"kind"`
	Date     string   `json:"date"`
	Odometer *float64 `json:"odometer"`
}

// readingAt is the newest reading on or before the date, nil when there is none.
func readingAt(readings []Reading, date string) *float64 {
	var best *Reading
	for i, r := range readings {
		if r.Date <= date && (best == nil || r.Date >= best.Date) {
			best = &readings[i]
		}
	}
	if best == nil {
		return nil
	}
	return &best.Value
}

// TireDistance is the distance driven on a set: for every stretch from a mount to the next unmount (or to the newest
// reading while it is mounted) the odometer at the end minus at the start, where an event without a value takes the
// newest reading on or before its date. A stretch with an end nobody knows counts for nothing. Nil when the set was
// mounted but no stretch can be measured, 0 when it never was. Events come in the order they happened.
func TireDistance(events []TireEvent, readings []Reading) *float64 {
	ordered := slices.DeleteFunc(slices.Clone(events), func(e TireEvent) bool { return e.Kind == "tread_measured" })
	slices.SortStableFunc(ordered, func(a, b TireEvent) int { return cmp.Compare(a.Date, b.Date) })
	mounts, measured, total := 0, false, 0.0
	mounted := false
	var start *float64
	finish := func(end *float64) {
		if mounted && start != nil && end != nil {
			total += max(0, *end-*start)
			measured = true
		}
		mounted = false
	}
	for _, e := range ordered {
		at := e.Odometer
		if at == nil {
			at = readingAt(readings, e.Date)
		}
		if e.Kind == "mounted" {
			finish(at)
			mounts++
			start, mounted = at, true
		} else {
			finish(at)
		}
	}
	if mounted {
		var newest *Reading
		for i, r := range readings {
			if newest == nil || r.Date >= newest.Date {
				newest = &readings[i]
			}
		}
		if newest != nil {
			finish(&newest.Value)
		}
	}
	if mounts == 0 {
		return new(0.0)
	}
	if !measured {
		return nil
	}
	return &total
}
