package core

import (
	"cmp"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	costTopAssets     = 10
	costTopCategories = 3
)

type costTally struct {
	key          string
	total, count int64
}

// costTallies adds up by key and keeps the order the keys came in, which decides between equal totals.
type costTallies struct {
	items []*costTally
	byKey map[string]*costTally
}

func (t *costTallies) add(key string, amount, count int64) {
	tally := t.byKey[key]
	if tally == nil {
		if t.byKey == nil {
			t.byKey = map[string]*costTally{}
		}
		tally = &costTally{key: key}
		t.byKey[key] = tally
		t.items = append(t.items, tally)
	}
	tally.total += amount
	tally.count += count
}

func (t *costTallies) get(key string) costTally {
	if tally := t.byKey[key]; tally != nil {
		return *tally
	}
	return costTally{key: key}
}

// largest sorts by total, then by the name of the key.
func (t *costTallies) largest(name func(key string) string) []*costTally {
	slices.SortStableFunc(t.items, func(a, b *costTally) int {
		return cmp.Or(cmp.Compare(b.total, a.total), collate.Compare(name(a.key), name(b.key)))
	})
	return t.items
}

func byKeyName(key string) string { return key }

// CostsSummary is the year in numbers. Totals, categories, months, assets and tax classes count the entries in the
// household currency that count as an expense; settlement covers every split entry with a payer. Recorded payments are
// not part of a year: the running balance with them is CostBalances.
func CostsSummary(c *app.Ctx, year int64, assetID, bookID, tagID *string) (out contract.CostsSummary, err error) {
	household, err := GetHousehold(c)
	if err != nil {
		return out, err
	}
	currency := household.Currency
	assetID, bookID, tagID = filled(assetID), filled(bookID), filled(tagID)
	if bookID != nil {
		if _, err := getCostBookRow(c, *bookID); err != nil {
			return out, err
		}
	}
	if tagID != nil {
		if _, err := getCostTagRow(c, *tagID); err != nil {
			return out, err
		}
	}
	from, to := costYear(year)
	var scope db.Filter
	scope.Add("e.date >= ? AND e.date <= ?", from, to)
	if assetID != nil {
		scope.Add("e.asset_id = ?", *assetID)
	}
	if bookID != nil {
		scope.Add("e.book_id = ?", *bookID)
	}
	if tagID != nil {
		scope.Add(entryHasTag, *tagID)
	}
	where := scope.Where()
	entries, err := db.Query[struct {
		row.CostEntry
		AssetName   *string
		TaxRelevant bool
	}](c.DB, "SELECT "+row.CostEntryTable.Cols("e")+`, a.name, b.tax_relevant FROM cost_entries e
		JOIN cost_books b ON b.id = e.book_id LEFT JOIN assets a ON a.id = e.asset_id `+where, scope.Args...)
	if err != nil {
		return out, err
	}
	shares, err := entryShares(c, where, scope.Args...)
	if err != nil {
		return out, err
	}
	payers, err := entryPayers(c, where, scope.Args...)
	if err != nil {
		return out, err
	}
	// The books of a group have balances of their own: the year of the household leaves them out of who owes whom, but
	// what its members bear of them is part of what the year cost.
	groups, err := groupBookIDs(c)
	if err != nil {
		return out, err
	}
	people, err := loadRoster(c, bookID)
	if err != nil {
		return out, err
	}

	out = contract.CostsSummary{Year: year, Currency: currency, Group: &people.group,
		ByCategory: []contract.DashboardCostsByCategory{}, ByAsset: []contract.CostsSummaryByAsset{},
		ByDeductible: []contract.CostsSummaryByDeductible{}, Settlement: []contract.CostsSummarySettlement{}}
	ledger := money.NewLedger()
	var categories, months, assets, deductibles costTallies
	assetNames := map[string]string{}
	for _, e := range entries {
		if e.ReviewNeeded {
			out.ReviewNeededCount++
		}
		entry, ok := ledgerEntryOf(e.CostEntry, currency)
		if !ok {
			out.OtherCurrencyCount++
			continue
		}
		inGroup := groups[e.BookID]
		spend := money.HouseholdSpend(entry, shares[e.ID], inGroup)
		// What the household's members bear nothing of is not the household's entry.
		switch {
		case inGroup && spend == 0:
		case !e.CountsAsExpense:
			out.EquityTotalMinor += spend
		default:
			out.ExpenseTotalMinor += spend
			categories.add(e.Category, spend, 1)
			months.add(e.Date[:7], spend, 1)
			if e.TaxRelevant {
				deductibles.add(e.Deductible, spend, 1)
			}
			if e.AssetID != nil {
				assets.add(*e.AssetID, spend, 1)
				assetNames[*e.AssetID] = or(e.AssetName, "")
			}
		}
		if inGroup == people.group {
			ledger.Book(entry, shares[e.ID], payers[e.ID])
		}
	}

	for _, t := range categories.largest(byKeyName) {
		out.ByCategory = append(out.ByCategory, contract.DashboardCostsByCategory{Category: t.key, TotalMinor: t.total, Count: t.count})
	}
	for month := range 12 {
		t := months.get(dates.Format(int(year), month+1, 1)[:7])
		out.ByMonth = append(out.ByMonth, contract.CostsSummaryByMonth{Month: t.key, TotalMinor: t.total, Count: t.count})
	}
	for _, t := range assets.largest(func(id string) string { return assetNames[id] }) {
		if len(out.ByAsset) < costTopAssets {
			out.ByAsset = append(out.ByAsset, contract.CostsSummaryByAsset{AssetID: t.key, AssetName: assetNames[t.key], TotalMinor: t.total, Count: t.count})
		}
	}
	for _, deductible := range contract.CostDeductibleValues {
		if t := deductibles.get(deductible); t.count > 0 {
			out.ByDeductible = append(out.ByDeductible, contract.CostsSummaryByDeductible{Deductible: deductible, TotalMinor: t.total, Count: t.count})
		}
	}
	rows := ledger.Balances(partiesOf(people, ledger.Involves))
	transfers := money.Settle(rows)
	out.People = []contract.CostsSummaryPeople{}
	for _, r := range rows {
		if !r.Outside {
			out.People = append(out.People, contract.CostsSummaryPeople{UserID: r.UserID, UserName: r.UserName, PaidMinor: r.PaidMinor,
				ShareMinor: r.ShareMinor, BalanceMinor: r.BalanceMinor})
		}
	}
	if !people.group {
		names := balanceNames(rows)
		for _, t := range transfers {
			out.Settlement = append(out.Settlement, contract.CostsSummarySettlement{FromUserID: t.FromUserID, FromName: names[t.FromUserID],
				ToUserID: t.ToUserID, ToName: names[t.ToUserID], AmountMinor: t.AmountMinor})
		}
	}
	out.Parties, out.SuggestedTransfers = partyRows(rows), transferRows(transfers, rows)
	out.UnassignedPayerCount = ledger.Unassigned
	return out, nil
}

// CostsYearToDate is the dashboard's slice: what this year has cost so far, all books together and per book, with the
// largest categories. It counts the same entries as CostsSummary but only groups them.
func CostsYearToDate(c *app.Ctx) (out contract.DashboardCosts, err error) {
	year, err := strconv.ParseInt(c.Today[:4], 10, 64)
	if err != nil {
		return out, err
	}
	household, err := GetHousehold(c)
	if err != nil {
		return out, err
	}
	currency := household.Currency
	from, to := costYear(year)
	const inYear = "e.date >= ? AND e.date <= ? AND e.counts_as_expense = 1"
	// Entries of ordinary books are summed in SQL; the books of a group add what the household's members bear of them.
	sums := func(by string) ([]struct {
		Key          string
		Total, Count int64
	}, error) {
		return db.Query[struct {
			Key          string
			Total, Count int64
		}](c.DB, "SELECT "+by+", sum("+amountIn("e")+"), count(*) FROM cost_entries e WHERE "+inYear+" AND "+countsIn("e")+
			" AND "+notInGroupBook("e.book_id")+" GROUP BY "+by, currency, from, to, currency, currency)
	}
	bookSums, err := sums("e.book_id")
	if err != nil {
		return out, err
	}
	categorySums, err := sums("e.category")
	if err != nil {
		return out, err
	}
	group, err := groupBookSpend(c, currency, inYear, from, to)
	if err != nil {
		return out, err
	}
	var books, categories costTallies
	for _, s := range bookSums {
		books.add(s.Key, s.Total, s.Count)
	}
	for _, s := range categorySums {
		categories.add(s.Key, s.Total, s.Count)
	}
	for _, g := range group {
		books.add(g.BookID, g.SpendMinor, 1)
		categories.add(g.Category, g.SpendMinor, 1)
	}
	records, err := db.List[row.CostBook](c.DB, "")
	if err != nil {
		return out, err
	}
	byID := byID(records, func(b row.CostBook) string { return b.ID })
	out = contract.DashboardCosts{Year: year, Currency: currency, ByBook: []contract.DashboardCostsByBook{},
		ByCategory: []contract.DashboardCostsByCategory{}}
	for _, t := range books.largest(func(id string) string { return byID[id].Name }) {
		book := byID[t.key]
		out.ByBook = append(out.ByBook, contract.DashboardCostsByBook{BookID: book.ID, BookName: book.Name, TaxRelevant: book.TaxRelevant,
			Archived: book.ArchivedAt != nil, TotalMinor: t.total, Count: t.count})
		out.TotalMinor += t.total
	}
	for _, t := range categories.largest(byKeyName) {
		if len(out.ByCategory) < costTopCategories {
			out.ByCategory = append(out.ByCategory, contract.DashboardCostsByCategory{Category: t.key, TotalMinor: t.total, Count: t.count})
		}
	}
	return out, nil
}
