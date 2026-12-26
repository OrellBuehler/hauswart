package money

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// People are named by one id: a member's user id or, for a person outside the household in a group book, the id of
// their row in the book (Outside). Money is ordered and keyed by it, compared byte by byte and never by a collation:
// the order decides who gets a remainder, so it must not change with the machine that reads a stored entry.

// Person is somebody a split can be among.
type Person struct {
	ID           string `json:"id"`
	OwnershipBPS int64  `json:"ownershipBps"`
	Outside      bool   `json:"outside,omitzero"`
}

// Share is the frozen part of a person in an entry, in basis points. ShareMinor is the exact amount of a split entered
// as amounts, a positive magnitude in the currency of the entry; nil for every other split.
type Share struct {
	UserID     string `json:"userId"`
	Outside    bool   `json:"outside,omitzero"`
	ShareBPS   int64  `json:"shareBps"`
	ShareMinor *int64 `json:"shareMinor"`
}

// Part is what of an entry's amount a share comes to, signed like the amount.
type Part struct {
	UserID      string `json:"userId"`
	Outside     bool   `json:"outside,omitzero"`
	ShareBPS    int64  `json:"shareBps"`
	AmountMinor int64  `json:"amountMinor"`
}

// PersonAmount is a positive amount of a person: what they paid, or their exact part of a split.
type PersonAmount struct {
	UserID      string `json:"userId"`
	Outside     bool   `json:"outside,omitzero"`
	AmountMinor int64  `json:"amountMinor"`
}

func byPerson[T any](items []T, id func(T) string) []T {
	out := slices.Clone(items)
	slices.SortStableFunc(out, func(a, b T) int { return strings.Compare(id(a), id(b)) })
	return out
}

func shareID(s Share) string         { return s.UserID }
func amountID(a PersonAmount) string { return a.UserID }

// SharesFor is the frozen shares of a split that is not custom, adding up to 10000: `ownership` weighs the people by
// what they own (nobody with 0% pays; all zero falls back to equal), `equal` weighs everybody the same, `none` is not
// split.
func SharesFor(mode string, people []Person) []Share {
	if mode == contract.CostSplitModeNone || len(people) == 0 {
		return []Share{}
	}
	sorted := byPerson(people, func(p Person) string { return p.ID })
	weights := make([]int64, len(sorted))
	some := false
	for i, p := range sorted {
		if mode == contract.CostSplitModeOwnership {
			weights[i] = max(0, p.OwnershipBPS)
		}
		some = some || weights[i] > 0
	}
	if !some {
		for i := range weights {
			weights[i] = 1
		}
	}
	out := []Share{}
	for i, bps := range Allocate(contract.ShareBpsTotal, weights) {
		if bps > 0 {
			out = append(out, Share{UserID: sorted[i].ID, Outside: sorted[i].Outside, ShareBPS: bps})
		}
	}
	return out
}

// exactParts says whether the stored amounts of the shares are the parts of the amount.
func exactParts(amount int64, shares []Share) bool {
	sum := int64(0)
	for _, s := range shares {
		if s.ShareMinor == nil || *s.ShareMinor <= 0 {
			return false
		}
		sum += *s.ShareMinor
	}
	return len(shares) > 0 && sum == max(amount, -amount)
}

// AmountsFor is each person's part of the amount, in the order of their ids, and the one place that decides it: the
// stored amounts of a split entered as amounts, else the amount divided by the basis points.
func AmountsFor(amount int64, shares []Share) []Part {
	sorted := byPerson(shares, shareID)
	out := make([]Part, len(sorted))
	for i, s := range sorted {
		out[i] = Part{UserID: s.UserID, Outside: s.Outside, ShareBPS: s.ShareBPS}
	}
	if len(out) == 0 {
		return out
	}
	if exactParts(amount, sorted) {
		for i, s := range sorted {
			out[i].AmountMinor = *s.ShareMinor
			if amount < 0 {
				out[i].AmountMinor = -*s.ShareMinor
			}
		}
		return out
	}
	weights := make([]int64, len(sorted))
	for i, s := range sorted {
		weights[i] = s.ShareBPS
	}
	for i, part := range Allocate(amount, weights) {
		out[i].AmountMinor = part
	}
	return out
}

// CustomSplitBy says how the shares of a custom split were entered, as AmountsFor reads them: `amount` or `percent`,
// nil for any other split.
func CustomSplitBy(splitMode string, amount int64, shares []Share) *string {
	if splitMode != contract.CostSplitModeCustom {
		return nil
	}
	if exactParts(amount, shares) {
		return new(contract.CostCustomSplitByAmount)
	}
	return new(contract.CostCustomSplitByPercent)
}

// SharesFromAmounts gives the basis points that stand for exact parts, for everything that only reads basis points.
// Everybody who bears something gets at least 1: the points, less one for every reserved person, are divided among the
// others by their amounts; whoever gets 0 is reserved too and the round is done again. So the shares add up to 10000, a
// larger amount never gets fewer points than a smaller one, and where nobody would get 0 it is the plain
// largest-remainder split.
func SharesFromAmounts(amounts []PersonAmount) []Share {
	sorted := byPerson(amounts, amountID)
	out := make([]Share, len(sorted))
	for i, a := range sorted {
		out[i] = Share{UserID: a.UserID, Outside: a.Outside, ShareBPS: 1, ShareMinor: new(a.AmountMinor)}
	}
	if len(out) == 0 {
		return out
	}
	reserved := make([]bool, len(sorted))
	for {
		var open []int
		var weights []int64
		for i, a := range sorted {
			if !reserved[i] {
				open, weights = append(open, i), append(weights, a.AmountMinor)
			}
		}
		points := Allocate(contract.ShareBpsTotal-int64(len(sorted)-len(open)), weights)
		done := true
		for j, i := range open {
			if points[j] == 0 {
				reserved[i], done = true, false
			}
		}
		if done {
			for j, i := range open {
				out[i].ShareBPS = points[j]
			}
			return out
		}
	}
}

// PayersOf is who paid an entry, in the order of their ids: its payer rows when it has them, else the one member of the
// column, who paid all of it, else nobody.
func PayersOf(amount int64, paidBy *string, rows []PersonAmount) []PersonAmount {
	if len(rows) > 0 {
		return byPerson(rows, amountID)
	}
	if paidBy == nil {
		return []PersonAmount{}
	}
	return []PersonAmount{{UserID: *paidBy, AmountMinor: max(amount, -amount)}}
}

// MainMember is the member who paid most, the earlier id on a tie; nil when no member paid.
func MainMember(payers []PersonAmount) *string {
	var best *PersonAmount
	for i, p := range payers {
		if !p.Outside && (best == nil || p.AmountMinor > best.AmountMinor || p.AmountMinor == best.AmountMinor && p.UserID < best.UserID) {
			best = &payers[i]
		}
	}
	if best == nil {
		return nil
	}
	return &best.UserID
}

// StoredPayers is how payers are stored: nobody, or one member, is the column alone; anything else is rows, with the
// column naming the member who paid most.
func StoredPayers(payers []PersonAmount) (paidBy *string, rows []PersonAmount) {
	switch {
	case len(payers) == 0:
		return nil, []PersonAmount{}
	case len(payers) == 1 && !payers[0].Outside:
		return new(payers[0].UserID), []PersonAmount{}
	}
	return MainMember(payers), byPerson(payers, amountID)
}

// ScalePayers is the payers of an entry whose amount changes: each pays in proportion to what they paid, and one who
// would pay nothing is left out.
func ScalePayers(payers []PersonAmount, magnitude int64) []PersonAmount {
	sorted := byPerson(payers, amountID)
	weights := make([]int64, len(sorted))
	for i, p := range sorted {
		weights[i] = p.AmountMinor
	}
	out := []PersonAmount{}
	for i, part := range Allocate(magnitude, weights) {
		if part > 0 {
			out = append(out, PersonAmount{UserID: sorted[i].UserID, Outside: sorted[i].Outside, AmountMinor: part})
		}
	}
	return out
}
