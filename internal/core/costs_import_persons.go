package core

import (
	"maps"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/money"
)

// personValue is a person's value in a row, as a magnitude in fine units.
type personValue struct {
	userID string
	fine   int64
}

// importParts is each person's part of an amount in minor units (magnitudes that add up to it, people who bear nothing
// left out), or the row code that says why there is none. weighted: the values did not add up to the cent or had more
// decimals, so the amount was divided by largest remainder.
type importParts struct {
	parts    map[string]int64
	weighted bool
	code     string
}

func nonzeroValues(values []personValue) (out []personValue, sum int64) {
	for _, v := range values {
		if v.fine > 0 {
			out, sum = append(out, v), sum+v.fine
		}
	}
	// User ids are ordered by their bytes wherever a remainder is handed out, so that a re-import splits alike.
	slices.SortStableFunc(out, func(a, b personValue) int { return strings.Compare(a.userID, b.userID) })
	return out, sum
}

// dividedParts divides an amount by the values, ties to the earlier id.
func dividedParts(absMinor int64, values []personValue) map[string]int64 {
	weights := make([]int64, len(values))
	for i, v := range values {
		weights[i] = v.fine
	}
	out := map[string]int64{}
	for i, part := range money.Allocate(absMinor, weights) {
		if part > 0 {
			out[values[i].userID] = part
		}
	}
	return out
}

// partsFromAmounts takes whole minor units that add up to the amount as they are. Values off by at most one minor unit
// per person who has one (rounding in the source) or with more decimals than the currency are weights.
func partsFromAmounts(absMinor int64, values []personValue) importParts {
	nonzero, sum := nonzeroValues(values)
	if len(nonzero) == 0 {
		return importParts{code: contract.CostImportRowCodeNoShare}
	}
	target := absMinor * importFine
	whole := !slices.ContainsFunc(nonzero, func(v personValue) bool { return v.fine%importFine != 0 })
	switch {
	case sum == target && whole:
		parts := map[string]int64{}
		for _, v := range nonzero {
			parts[v.userID] = v.fine / importFine
		}
		return importParts{parts: parts}
	case max(sum-target, target-sum) <= int64(len(nonzero))*importFine:
		return importParts{parts: dividedParts(absMinor, nonzero), weighted: true}
	}
	return importParts{code: contract.CostImportRowCodeSharesDoNotAddUp}
}

// partsFromPercents: percentages (fine units of a hundredth of a percent) must add up to 100 within 0.1 points per
// person; a set that is not exactly 100 is divided in proportion and says so.
func partsFromPercents(absMinor int64, values []personValue) importParts {
	nonzero, sum := nonzeroValues(values)
	if len(nonzero) == 0 {
		return importParts{code: contract.CostImportRowCodeNoShare}
	}
	const hundred = 100 * 100 * importFine
	if max(sum-hundred, hundred-sum) > int64(len(nonzero))*10*importFine {
		return importParts{code: contract.CostImportRowCodeSharesDoNotAddUp}
	}
	return importParts{parts: dividedParts(absMinor, nonzero), weighted: sum != hundred}
}

// partsFromWeights: 2 bears twice what 1 bears.
func partsFromWeights(absMinor int64, values []personValue) importParts {
	nonzero, _ := nonzeroValues(values)
	if len(nonzero) == 0 {
		return importParts{code: contract.CostImportRowCodeNoShare}
	}
	return importParts{parts: dividedParts(absMinor, nonzero)}
}

// entrySplit is how an entry with these parts is booked: `equal` when the equal split of the amount among the people who
// bear something gives exactly these parts (participants nil for everybody), else `custom` with the exact amounts.
type entrySplit struct {
	mode         string
	participants []string
	amounts      []money.PersonAmount
}

func splitForParts(absMinor int64, parts map[string]int64, people []money.Person) entrySplit {
	ids := slices.Sorted(maps.Keys(parts))
	participants := []money.Person{}
	for _, p := range people {
		if _, bears := parts[p.ID]; bears {
			participants = append(participants, p)
		}
	}
	if len(participants) == len(ids) {
		equal := money.AmountsFor(absMinor, money.SharesFor(contract.CostSplitModeEqual, participants))
		if len(equal) == len(ids) && !slices.ContainsFunc(equal, func(e money.Part) bool { return parts[e.UserID] != e.AmountMinor }) {
			if len(ids) == len(people) {
				ids = nil
			}
			return entrySplit{mode: contract.CostSplitModeEqual, participants: ids}
		}
	}
	amounts := make([]money.PersonAmount, len(ids))
	for i, id := range ids {
		amounts[i] = money.PersonAmount{UserID: id, AmountMinor: parts[id]}
	}
	return entrySplit{mode: contract.CostSplitModeCustom, amounts: amounts}
}

type payerParts struct {
	userID      string
	amountMinor int64
	parts       map[string]int64
}

// splitAmongPayers is one entry per payer when several paid: each payer but the last takes, by largest remainder, its
// share of what every person still has to bear, the last the rest. So each entry's parts add up to its amount and each
// person's parts across the entries to their share.
func splitAmongPayers(payers []money.PersonAmount, parts map[string]int64) []payerParts {
	people := slices.Sorted(maps.Keys(parts))
	left := maps.Clone(parts)
	out := make([]payerParts, len(payers))
	for i, payer := range payers {
		own := map[string]int64{}
		if i == len(payers)-1 {
			for _, id := range people {
				if left[id] > 0 {
					own[id] = left[id]
				}
			}
		} else {
			weights := make([]int64, len(people))
			some := false
			for j, id := range people {
				weights[j] = left[id]
				some = some || weights[j] > 0
			}
			if some {
				for j, part := range money.Allocate(payer.AmountMinor, weights) {
					if part > 0 {
						own[people[j]] = part
						left[people[j]] -= part
					}
				}
			}
		}
		out[i] = payerParts{payer.UserID, payer.AmountMinor, own}
	}
	return out
}
