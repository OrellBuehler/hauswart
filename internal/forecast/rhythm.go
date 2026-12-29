package forecast

import (
	"slices"
	"strings"
	"unicode"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
)

// Booked is a payment of the past.
type Booked struct {
	EntryID     string `json:"entryId"`
	Date        string `json:"date"`
	AmountMinor int64  `json:"amountMinor"`
}

// Rhythm is a payment that comes back every so many months.
type Rhythm struct {
	Months int
	// AmountMinor is the last amount when it did not change, else the average of a year's payments, which BasedOn counts.
	AmountMinor int64
	BasedOn     int64
	// Last is the newest payment.
	Last Booked
}

// steps are the rhythms looked for, with the days a payment may be early or late.
var steps = []struct{ months, slack int }{{1, 8}, {2, 12}, {3, 20}, {6, 30}, {12, 45}}

const (
	// daysPerMonth is a rounded average, only used to tell the steps apart.
	daysPerMonth = 30.44
	// togetherDays: payments this close are one payment in several parts (two people's premiums).
	togetherDays = 5
	minPayments  = 3
)

// Slack is how many days a payment of this rhythm may be late before it counts as over.
func Slack(months int) int {
	for _, s := range steps {
		if s.months >= months {
			return s.slack
		}
	}
	return steps[len(steps)-1].slack
}

func stepOf(days int) int {
	for _, s := range steps {
		if off := float64(days) - float64(s.months)*daysPerMonth; off <= float64(s.slack) && off >= -float64(s.slack) {
			return s.months
		}
	}
	return 0
}

func within(a, b, percent int64) bool {
	return (a < 0) == (b < 0) && abs(a-b)*100 <= percent*max(abs(a), abs(b))
}

func abs(n int64) int64 { return max(n, -n) }

// FindRhythm looks for the rhythm of payments to one payee, nil without one: the newest payments have to follow each other
// evenly, at least three of them or two a year apart, and the next must not be long overdue.
func FindRhythm(booked []Booked, today string) *Rhythm {
	booked = slices.Clone(booked)
	slices.SortStableFunc(booked, func(a, b Booked) int { return strings.Compare(a.Date, b.Date) })
	var paid []Booked
	for _, b := range booked {
		if n := len(paid); n > 0 && dates.DiffDays(b.Date, paid[n-1].Date) <= togetherDays {
			paid[n-1].AmountMinor += b.AmountMinor
			continue
		}
		paid = append(paid, b)
	}
	if len(paid) == 0 {
		return nil
	}
	amounts := make([]int64, len(paid))
	for i, p := range paid {
		amounts[i] = p.AmountMinor
	}
	slices.Sort(amounts)
	median := amounts[len(amounts)/2]
	// A single payment of another size (a final bill) does not break the rhythm of the others.
	paid = slices.DeleteFunc(paid, func(p Booked) bool { return !within(p.AmountMinor, median, 50) })
	if len(paid) < 2 {
		return nil
	}

	last := paid[len(paid)-1]
	months := stepOf(dates.DiffDays(last.Date, paid[len(paid)-2].Date))
	first := len(paid) - 1
	for first > 0 && months > 0 && stepOf(dates.DiffDays(paid[first].Date, paid[first-1].Date)) == months {
		first--
	}
	run := paid[first:]
	yearly := months == 12 && len(run) == 2 && within(run[0].AmountMinor, run[1].AmountMinor, 25)
	if len(run) < minPayments && !yearly {
		return nil
	}
	if dates.AddDays(dates.AddMonths(last.Date, months), Slack(months)) < today {
		return nil
	}

	year := run[max(0, len(run)-12/months):]
	r := &Rhythm{Months: months, Last: last, BasedOn: int64(len(year))}
	sum := int64(0)
	for _, p := range year {
		sum += p.AmountMinor
	}
	r.AmountMinor = (sum + r.BasedOn/2) / r.BasedOn
	if run[len(run)-2].AmountMinor == last.AmountMinor {
		r.AmountMinor = last.AmountMinor
	}
	return r
}

// Dates are the days every so many months from the anchor (which is not one of them when it is paid already) inside the
// forecast. One that should have come by now is expected on the first day.
func Dates(anchor string, months int, paid bool, from, to string) []string {
	var out []string
	for k := 0; ; k++ {
		date := dates.AddMonths(anchor, k*months)
		switch {
		case k == 0 && paid:
			continue
		case k == 1 && paid && date < from:
			date = from
		case date < from:
			continue
		}
		if date > to {
			return out
		}
		out = append(out, date)
	}
}

// noise are words that say when or that something is paid, not what.
var noise = []string{"rechnung", "zahlung", "akonto", "prämie", "beitrag", "quartal", "monat", "jahr", "jahresrechnung", "januar", "februar",
	"märz", "april", "juni", "juli", "august", "september", "oktober", "november", "dezember", "invoice", "payment", "premium",
	"quarter", "month", "year", "january", "february", "march", "june", "july", "october", "december", "schweiz",
	"versicherung", "versicherungen", "insurance", "gmbh", "sàrl", "service", "kosten", "costs", "für", "und", "der", "die", "das", "von", "mit",
	"the", "and", "for"}

// Words are the words of a text that say what it is about: at least three letters, no numbers, no months.
func Words(text string) []string {
	words := strings.FieldsFunc(js.NameKey(text), func(r rune) bool { return !unicode.IsLetter(r) })
	return slices.DeleteFunc(words, func(w string) bool { return len([]rune(w)) < 3 || slices.Contains(noise, w) })
}

// PayeeKey is what the texts of one repeating payment have in common ("Akonto Q3 2026" and "Akonto Q4 2026").
func PayeeKey(text string) string {
	words := strings.FieldsFunc(js.NameKey(text), func(r rune) bool { return !unicode.IsLetter(r) })
	words = slices.DeleteFunc(words, func(w string) bool { return len([]rune(w)) < 2 || slices.Contains(months, w) })
	return strings.Join(words, " ")
}

var months = []string{"januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november",
	"dezember", "january", "february", "march", "may", "june", "july", "october", "december", "jan", "feb", "mär", "apr", "jun",
	"jul", "aug", "sep", "okt", "nov", "dez", "oct", "dec"}
