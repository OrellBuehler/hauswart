// Package dates holds date math on `YYYY-MM-DD` strings and the time-zone helpers of src/lib/dates.ts.
package dates

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"sync"
	"time"
	_ "time/tzdata" // the image has no zone files
)

const (
	DayMS  = 86_400_000
	HourMS = 3_600_000

	// MinDate and MaxDate bound the dates a request may carry, so that math on them never leaves the years 1 to 9999.
	MinDate = "1900-01-01"
	MaxDate = "2200-12-31"
)

var monthDays = [...]int{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}

// Instant is a point in time in milliseconds since the epoch: an integer in the database, UTC ISO 8601 on the wire.
type Instant int64

func (i Instant) ISO() string { return ISO(int64(i)) }

func (i Instant) MarshalText() ([]byte, error) { return []byte(i.ISO()), nil }

func (i *Instant) UnmarshalText(b []byte) error {
	ms, ok := ParseInstant(string(b))
	if !ok {
		return errors.New("not an ISO 8601 instant")
	}
	*i = Instant(ms)
	return nil
}

// At is a pointer to an instant, for nullable columns.
func At(ms int64) *Instant {
	i := Instant(ms)
	return &i
}

// ISO writes ms since epoch as `2026-01-31T09:15:00.000Z`.
func ISO(ms int64) string {
	t := time.UnixMilli(ms).UTC()
	if y := t.Year(); y > 9999 || y < 0 {
		sign := '+'
		if y < 0 {
			sign, y = '-', -y
		}
		return fmt.Sprintf("%c%06d%s", sign, y, t.Format("-01-02T15:04:05.000Z"))
	}
	return t.Format("2006-01-02T15:04:05.000Z")
}

// ParseInstant reads an ISO 8601 instant with a zone, cut to milliseconds as Date.parse does.
func ParseInstant(s string) (int64, bool) {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return 0, false
	}
	return t.UnixMilli(), true
}

func IsLeapYear(year int) bool { return year%4 == 0 && year%100 != 0 || year%400 == 0 }

func DaysInMonth(year, month int) int {
	if month < 1 || month > 12 {
		panic(fmt.Sprintf("invalid month: %d", month))
	}
	if month == 2 && IsLeapYear(year) {
		return 29
	}
	return monthDays[month-1]
}

func digits(s string) (int, bool) {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
		n = n*10 + int(s[i]-'0')
	}
	return n, true
}

func split(value string) (y, m, d int, ok bool) {
	if len(value) != 10 || value[4] != '-' || value[7] != '-' {
		return
	}
	y, ok1 := digits(value[:4])
	m, ok2 := digits(value[5:7])
	d, ok3 := digits(value[8:])
	ok = ok1 && ok2 && ok3 && y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= DaysInMonth(y, m)
	return
}

func IsValid(value string) bool {
	_, _, _, ok := split(value)
	return ok
}

func IsSupported(value string) bool {
	return IsValid(value) && value >= MinDate && value <= MaxDate
}

var minSupported, maxSupported = int64(DayNumber(MinDate)) * DayMS, int64(DayNumber(MaxDate)+1) * DayMS

// IsSupportedInstant says whether an instant falls on a supported date in UTC.
func IsSupportedInstant(ms int64) bool { return ms >= minSupported && ms < maxSupported }

// Parse splits a valid date; an invalid one is a bug of the caller and panics.
func Parse(value string) (year, month, day int) {
	y, m, d, ok := split(value)
	if !ok {
		panic(fmt.Sprintf("not a valid YYYY-MM-DD date: %q", value))
	}
	return y, m, d
}

func Format(year, month, day int) string {
	if year < 1 || year > 9999 {
		panic(fmt.Sprintf("year out of range: %d", year))
	}
	if day < 1 || day > DaysInMonth(year, month) {
		panic(fmt.Sprintf("invalid day %d for %d-%d", day, year, month))
	}
	b := make([]byte, 0, 10)
	pad := func(n, width int) {
		s := strconv.Itoa(n)
		for range width - len(s) {
			b = append(b, '0')
		}
		b = append(b, s...)
	}
	pad(year, 4)
	b = append(b, '-')
	pad(month, 2)
	b = append(b, '-')
	pad(day, 2)
	return string(b)
}

// DayNumber counts days since 1970-01-01 (negative before).
func DayNumber(date string) int {
	y, m, d := Parse(date)
	return int(time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC).Unix() / 86400)
}

func FromDayNumber(days int) string {
	t := time.Unix(int64(days)*86400, 0).UTC()
	return Format(t.Year(), int(t.Month()), t.Day())
}

func AddDays(date string, days int) string { return FromDayNumber(DayNumber(date) + days) }

// AddMonths keeps the day, or takes the last one of a shorter month.
func AddMonths(date string, months int) string {
	y, m, d := Parse(date)
	total := y*12 + m - 1 + months
	y = int(math.Floor(float64(total) / 12))
	m = total - y*12 + 1
	return Format(y, m, min(d, DaysInMonth(y, m)))
}

func AddYears(date string, years int) string { return AddMonths(date, years*12) }

// Weekday is the ISO weekday: 1 = Monday ... 7 = Sunday.
func Weekday(date string) int { return ((DayNumber(date)+3)%7+7)%7 + 1 }

func ISOWeekStart(date string) string { return AddDays(date, 1-Weekday(date)) }
func ISOWeekEnd(date string) string   { return AddDays(date, 7-Weekday(date)) }

func ISOWeek(date string) (year, week int) {
	y, m, d := Parse(date)
	return time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC).ISOWeek()
}

func MonthStart(date string) string {
	y, m, _ := Parse(date)
	return Format(y, m, 1)
}

func MonthEnd(date string) string {
	y, m, _ := Parse(date)
	return Format(y, m, DaysInMonth(y, m))
}

func QuarterStart(date string) string {
	y, m, _ := Parse(date)
	return Format(y, (m-1)/3*3+1, 1)
}

func QuarterEnd(date string) string { return MonthEnd(AddMonths(QuarterStart(date), 2)) }

func YearStart(date string) string { return date[:4] + "-01-01" }
func YearEnd(date string) string   { return date[:4] + "-12-31" }

// DiffDays is a - b in whole days.
func DiffDays(a, b string) int { return DayNumber(a) - DayNumber(b) }

// NthWeekdayOfMonth is the nth weekday (ISO 1-7) of a month, nth 1 = first, -1 = last; "" when the month has none.
func NthWeekdayOfMonth(year, month, wd, nth int) string {
	if nth == 0 {
		panic("nth must not be zero")
	}
	dim := DaysInMonth(year, month)
	var day int
	if nth > 0 {
		first := Weekday(Format(year, month, 1))
		day = 1 + (wd-first+7)%7 + 7*(nth-1)
	} else {
		last := Weekday(Format(year, month, dim))
		day = dim - (last-wd+7)%7 - 7*(-nth-1)
	}
	if day < 1 || day > dim {
		return ""
	}
	return Format(year, month, day)
}

var zones sync.Map

// Zone loads an IANA time zone.
func Zone(name string) (*time.Location, error) {
	if z, ok := zones.Load(name); ok {
		return z.(*time.Location), nil
	}
	if name == "" || name == "Local" {
		return nil, fmt.Errorf("unknown time zone %q", name)
	}
	z, err := time.LoadLocation(name)
	if err != nil {
		return nil, err
	}
	zones.Store(name, z)
	return z, nil
}

func mustZone(name string) *time.Location {
	z, err := Zone(name)
	if err != nil {
		panic(err)
	}
	return z
}

// LocalDate is the calendar date in the zone at the instant.
func LocalDate(zone string, ms int64) string {
	t := time.UnixMilli(ms).In(mustZone(zone))
	return Format(t.Year(), int(t.Month()), t.Day())
}

// LocalTime is the wall-clock time `HH:MM` in the zone at the instant.
func LocalTime(zone string, ms int64) string {
	return time.UnixMilli(ms).In(mustZone(zone)).Format("15:04")
}

// UTCOffset of the zone at the instant, in milliseconds (positive east of UTC).
func UTCOffset(zone string, ms int64) int64 {
	_, offset := time.UnixMilli(ms).In(mustZone(zone)).Zone()
	return int64(offset) * 1000
}

// ZonedInstant is the instant of the wall-clock time `date` `HH:MM` in the zone. A time a spring-forward gap skips
// keeps the offset from before the gap (02:30 becomes 03:30); one that occurs twice is the first of the two.
func ZonedInstant(date, clock, zone string) int64 {
	y, m, d := Parse(date)
	if !IsTime(clock) {
		panic(fmt.Sprintf("not a valid HH:MM time: %q", clock))
	}
	hour, _ := digits(clock[:2])
	minute, _ := digits(clock[3:])
	guess := time.Date(y, time.Month(m), d, hour, minute, 0, 0, time.UTC).UnixMilli()
	before, after := UTCOffset(zone, guess-DayMS), UTCOffset(zone, guess+DayMS)
	best, found := int64(0), false
	for _, offset := range []int64{before, after} {
		at := guess - offset
		if UTCOffset(zone, at) == offset && (!found || at < best) {
			best, found = at, true
		}
	}
	if !found {
		return guess - before
	}
	return best
}

// IsTime says whether the text is a time `HH:MM`.
func IsTime(s string) bool {
	if len(s) != 5 || s[2] != ':' {
		return false
	}
	h, ok1 := digits(s[:2])
	m, ok2 := digits(s[3:])
	return ok1 && ok2 && h < 24 && m < 60
}

// Time is the instant as a time.Time in UTC.
func (i Instant) Time() time.Time { return time.UnixMilli(int64(i)).UTC() }
