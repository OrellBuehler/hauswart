package forecast

import (
	"cmp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// Line is what one source expects of the coming year, reduced to what tells whether another line means the same payments.
type Line struct {
	Source string
	Area   string
	// Words say what the line is about and who is paid.
	Words []string
	// Payees are the words of who is paid alone.
	Payees     []string
	AssetIDs   []string
	Currency   string
	TotalMinor int64
	Payments   []Payment
	// Once is something done a single time, not again and again.
	Once bool
	// Apart is a line the household says is a payment of its own. Other lines may still be the same as it.
	Apart bool
}

type Payment struct {
	Date        string
	AmountMinor int64
}

// rank: of two lines for the same payments, the one from the earlier source is counted.
func rank(source string) int {
	return slices.Index([]string{contract.CostForecastSourceRecurring, contract.CostForecastSourceInsurance,
		contract.CostForecastSourceTask, contract.CostForecastSourceHistory, contract.CostForecastSourceReplacement}, source)
}

// sharesWord: "hausrat" is taken for "hausratversicherung", so one word may begin or end the other.
func sharesWord(a, b []string) bool {
	return slices.ContainsFunc(a, func(x string) bool {
		return slices.ContainsFunc(b, func(y string) bool {
			short, long := x, y
			if len(short) > len(long) {
				short, long = long, short
			}
			return short == long || len(short) >= 4 && (strings.HasPrefix(long, short) || strings.HasSuffix(long, short))
		})
	})
}

func sharesID(a, b []string) bool {
	return slices.ContainsFunc(a, func(id string) bool { return slices.Contains(b, id) })
}

// same says how good the reasons are to take two lines for the same payments, 0 for none.
func same(a, b Line) int {
	if a.Currency != b.Currency || a.TotalMinor <= 0 || b.TotalMinor <= 0 {
		return 0
	}
	if b.Source == contract.CostForecastSourceReplacement {
		// A task to replace the device, with its price, is that replacement.
		if a.Source == contract.CostForecastSourceTask && a.Once && sharesID(a.AssetIDs, b.AssetIDs) && a.TotalMinor*2 >= b.TotalMinor {
			return 1
		}
		return 0
	}
	near := func(percent int64) bool { return within(a.TotalMinor, b.TotalMinor, percent) }
	named, area := sharesWord(a.Words, b.Words), a.Area == b.Area
	switch {
	case named && area && near(20):
		return 4
	case sharesID(a.AssetIDs, b.AssetIDs) && area && near(5):
		return 3
	case named && near(2):
		return 2
	case area && a.Area == contract.CostForecastAreaInsurance && near(1):
		return 1
	}
	return 0
}

// Same says whether two lines are for the same payments; a is the one of the earlier source, or both of one.
func Same(a, b Line) bool { return same(a, b) > 0 }

// Duplicates says which lines are another line's payments once more: by the index of the line, the index of the one that
// counts. Each line stands for one line of another source, or for several policies paid with one bill.
func Duplicates(lines []Line) map[int]int {
	dup := map[int]int{}
	counted := func(i int) int {
		if k, ok := dup[i]; ok {
			return k
		}
		return i
	}
	taken := map[[2]int]bool{}
	for r := 1; r < 5; r++ {
		type pair struct{ line, kept, reason int }
		var pairs []pair
		for i, b := range lines {
			if rank(b.Source) != r || b.Apart {
				continue
			}
			for k, a := range lines {
				if rank(a.Source) < r {
					if reason := same(a, b); reason > 0 {
						pairs = append(pairs, pair{i, k, reason})
					}
				}
			}
		}
		off := func(p pair) int64 { return abs(lines[p.line].TotalMinor - lines[p.kept].TotalMinor) }
		slices.SortStableFunc(pairs, func(p, q pair) int {
			return cmp.Or(cmp.Compare(q.reason, p.reason), cmp.Compare(off(p), off(q)))
		})
		for _, p := range pairs {
			kept := counted(p.kept)
			if _, done := dup[p.line]; !done && !taken[[2]int{kept, r}] {
				dup[p.line] = kept
				taken[[2]int{kept, r}] = true
			}
		}
	}
	for i, line := range lines {
		if _, done := dup[i]; done || line.Area != contract.CostForecastAreaInsurance || line.Source == contract.CostForecastSourceInsurance {
			continue
		}
		joinPolicies(lines, i, dup)
	}
	return dup
}

// joinPolicies: one payment to an insurer can be for several policies.
func joinPolicies(lines []Line, bill int, dup map[int]int) {
	var policies []int
	sum := int64(0)
	for i, line := range lines {
		if _, done := dup[i]; !done && line.Source == contract.CostForecastSourceInsurance && line.Currency == lines[bill].Currency &&
			sharesWord(line.Payees, lines[bill].Words) {
			policies = append(policies, i)
			sum += line.TotalMinor
		}
	}
	if len(policies) < 2 || !within(sum, lines[bill].TotalMinor, 2) {
		return
	}
	if rank(lines[bill].Source) > rank(contract.CostForecastSourceInsurance) {
		if !lines[bill].Apart {
			dup[bill] = slices.MaxFunc(policies, func(a, b int) int { return cmp.Compare(lines[a].TotalMinor, lines[b].TotalMinor) })
		}
		return
	}
	for _, i := range policies {
		if !lines[i].Apart {
			dup[i] = bill
		}
	}
}

const billDays = 20

// BillOf finds the payment of a line a bill is for: around the same day and of nearly the same amount, or of a similar
// one to a payee with the same name. The payment is given as its index in the line; ok is false when there is none.
func BillOf(bill Line, lines []Line, used func(line, payment int) bool) (line, payment int, ok bool) {
	best := int64(-1)
	due := bill.Payments[0]
	for i, l := range lines {
		if l.Currency != bill.Currency || l.Source == contract.CostForecastSourceReplacement {
			continue
		}
		percent := int64(1)
		if sharesWord(l.Words, bill.Words) {
			percent = 20
		}
		for k, p := range l.Payments {
			days := abs(int64(dates.DiffDays(p.Date, due.Date)))
			if days > billDays || !within(p.AmountMinor, due.AmountMinor, percent) || used(i, k) {
				continue
			}
			if off := abs(p.AmountMinor-due.AmountMinor)*(billDays+1) + days; best < 0 || off < best {
				best, line, payment, ok = off, i, k, true
			}
		}
	}
	return line, payment, ok
}
