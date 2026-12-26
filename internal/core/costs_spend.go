package core

import (
	"cmp"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

// countsIn is the condition on cost_entries or settlements, aliased t, that a row counts in a currency: it is in it, or
// it was converted into it when it was booked. It takes the currency twice.
func countsIn(t string) string {
	return "(" + t + ".currency = ? OR (" + t + ".base_amount_minor IS NOT NULL AND " + t + ".base_currency = ?))"
}

// amountIn is what a row that counts comes to; it takes the currency once.
func amountIn(t string) string {
	return "CASE WHEN " + t + ".currency = ? THEN " + t + ".amount_minor ELSE " + t + ".base_amount_minor END"
}

// ledgerEntryOf is the entry as the ledger reads it in the household currency; false when it is in another one without a
// conversion, and counts nowhere.
func ledgerEntryOf(e row.CostEntry, household string) (money.Entry, bool) {
	amount := money.HouseholdAmount(e.AmountMinor, e.Currency, e.BaseAmountMinor, e.BaseCurrency, household)
	out := money.Entry{AmountMinor: e.AmountMinor, SplitMode: e.SplitMode, PaidByUserID: e.PaidByUserID}
	if e.Currency != household {
		out.HouseholdMinor = amount
	}
	return out, amount != nil
}

// GroupEntrySpend is what the household's members bear of an entry of a group book, signed like the entry; never 0.
type GroupEntrySpend struct {
	ID, BookID, Date, Category      string
	AssetID, DefectID, ServiceLogID *string
	CountsAsExpense                 bool
	Deductible                      string
	SpendMinor                      int64
}

// groupBookSpend is the entries of group books that count in the currency, with the members' part of each: the people
// outside the household pay theirs themselves. The totals of ordinary books leave group books out and add these. where
// narrows cost_entries e (`e.asset_id = ?`), "" for all.
func groupBookSpend(c *app.Ctx, currency, where string, args ...any) ([]GroupEntrySpend, error) {
	scope := "WHERE " + inGroupBook("e.book_id") + " AND " + countsIn("e")
	if where != "" {
		scope += " AND (" + where + ")"
	}
	args = append([]any{currency, currency}, args...)
	entries, err := db.Query[row.CostEntry](c.DB, "SELECT "+row.CostEntryTable.Cols("e")+" FROM cost_entries e "+scope, args...)
	if err != nil || len(entries) == 0 {
		return nil, err
	}
	shares, err := entryShares(c, scope, args...)
	if err != nil {
		return nil, err
	}
	out := []GroupEntrySpend{}
	for _, e := range entries {
		entry, _ := ledgerEntryOf(e, currency)
		if spend := money.HouseholdSpend(entry, shares[e.ID], true); spend != 0 {
			out = append(out, GroupEntrySpend{e.ID, e.BookID, e.Date, e.Category, e.AssetID, e.DefectID, e.ServiceLogID,
				e.CountsAsExpense, e.Deductible, spend})
		}
	}
	return out, nil
}

// costsOfSQL is two columns of a select list: what the booked entries of a defect or a service log entry add up to in
// the household currency, and how many there are. by is defect_id or service_log_id, idColumn what it is compared to.
// The members' part of entries in group books needs their shares, so the sum leaves them out and the reader adds
// groupBookCostsOf.
func costsOfSQL(by, idColumn string) string {
	const currency = "coalesce((SELECT currency FROM household LIMIT 1), 'CHF')"
	linked := " FROM cost_entries WHERE cost_entries." + by + " = " + idColumn
	return "(SELECT coalesce(sum(CASE WHEN currency = " + currency + " THEN amount_minor ELSE base_amount_minor END), 0)" + linked +
		" AND (currency = " + currency + " OR (base_amount_minor IS NOT NULL AND base_currency = " + currency + "))" +
		" AND " + notInGroupBook("cost_entries.book_id") + "), (SELECT count(*)" + linked + ")"
}

// groupBookCostsOf is what the members bear of the group books' entries linked to defects (by is defect_id) or service
// log entries (service_log_id), by their id. nil ids reads every linked one, which is cheaper for a list.
func groupBookCostsOf(c *app.Ctx, by string, ids []string) (map[string]int64, error) {
	out := map[string]int64{}
	if ids != nil && len(ids) == 0 {
		return out, nil
	}
	currency, err := db.Value[string](c.DB, "SELECT currency FROM household LIMIT 1")
	if err != nil {
		return nil, err
	}
	where, args := "e."+by+" IS NOT NULL", []any{}
	if ids != nil {
		where, args = "e."+by+" IN (?)", []any{db.In(ids)}
	}
	spend, err := groupBookSpend(c, cmp.Or(currency, contract.CurrencyChf), where, args...)
	for _, s := range spend {
		id := s.DefectID
		if by == "service_log_id" {
			id = s.ServiceLogID
		}
		out[or(id, "")] += s.SpendMinor
	}
	return out, err
}
