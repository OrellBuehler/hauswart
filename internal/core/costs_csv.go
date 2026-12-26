package core

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Columns are only ever added at the end, so that a spreadsheet or script built on the earlier ones keeps working.
var costCsvColumns = []string{"date", "title", "amount", "currency", "category", "payee", "paid_by", "split", "counts_as_expense",
	"deductible", "asset", "room", "defect", "notes", "source", "id", "book", "tags", "exchange_rate", "amount_household", "payers"}

// csvField is one cell. Text a spreadsheet would read as a formula gets an apostrophe in front, so a payee or title that
// came from outside can never run anything.
func csvField(value string) string {
	if value == "" {
		return ""
	}
	if strings.ContainsRune("=+-@\t\r", rune(value[0])) {
		value = "'" + value
	}
	if strings.ContainsAny(value, ";\"\r\n") {
		return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
	}
	return value
}

// csvAmount is a plain decimal with a point and no separator of thousands.
func csvAmount(amount int64, currency string) (string, error) {
	exponent, err := money.CurrencyExponent(currency)
	return money.ToDecimalString(amount, exponent), err
}

// CostsCSV is the entries of a year (of one book, of one tag), oldest first, as CSV with byte order mark, semicolons and
// CRLF, and the name the file downloads under.
func CostsCSV(c *app.Ctx, year int64, bookID, tagID *string) (name, content string, err error) {
	bookID, tagID = filled(bookID), filled(tagID)
	name = "hauswart-costs-" + strconv.FormatInt(year, 10)
	from, to := costYear(year)
	var scope db.Filter
	scope.Add("e.date >= ? AND e.date <= ?", from, to)
	if bookID != nil {
		book, err := getCostBookRow(c, *bookID)
		if err != nil {
			return "", "", err
		}
		name += "-" + book.Slug
		scope.Add("e.book_id = ?", *bookID)
	}
	if tagID != nil {
		if _, err := getCostTagRow(c, *tagID); err != nil {
			return "", "", err
		}
		scope.Add(entryHasTag, *tagID)
	}
	household, err := GetHousehold(c)
	if err != nil {
		return "", "", err
	}
	rows, err := db.Query[struct {
		row.CostEntry
		BookName            string
		AssetName, RoomName *string
		DefectNumber        *int64
		DefectTitle         *string
		PaidByName          *string
	}](c.DB, "SELECT "+row.CostEntryTable.Cols("e")+`, b.name, a.name, r.name, d.number, d.title, coalesce(u.display_name, u.username)
		FROM cost_entries e JOIN cost_books b ON b.id = e.book_id LEFT JOIN assets a ON a.id = e.asset_id
		LEFT JOIN rooms r ON r.id = e.room_id LEFT JOIN defects d ON d.id = e.defect_id LEFT JOIN users u ON u.id = e.paid_by_user_id `+
		scope.Where()+" ORDER BY e.date, e.created_at, e.rowid", scope.Args...)
	if err != nil {
		return "", "", err
	}
	ids := make([]string, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	tags, err := tagsOfEntries(c, ids)
	if err != nil {
		return "", "", err
	}
	// Who paid what, for the entries that have payer rows (several people, or somebody outside the household).
	paid, err := db.Query[struct {
		EntryID             string
		Name                *string
		Amount, EntryAmount int64
		Currency            string
	}](c.DB, `SELECT p.entry_id, coalesce(u.display_name, u.username, o.name), p.amount_minor, e.amount_minor, e.currency
		FROM cost_entry_payers p JOIN cost_entries e ON e.id = p.entry_id LEFT JOIN users u ON u.id = p.user_id
		LEFT JOIN cost_book_participants o ON o.id = p.participant_id `+scope.Where()+" ORDER BY coalesce(p.participant_id, p.user_id)", scope.Args...)
	if err != nil {
		return "", "", err
	}
	payers := map[string][]string{}
	for _, p := range paid {
		if p.EntryAmount < 0 {
			p.Amount = -p.Amount
		}
		amount, err := csvAmount(p.Amount, p.Currency)
		if err != nil {
			return "", "", err
		}
		payers[p.EntryID] = append(payers[p.EntryID], js.Trim(or(p.Name, "")+" "+amount))
	}

	var out strings.Builder
	out.WriteString("\ufeff" + strings.Join(costCsvColumns, ";") + "\r\n")
	for _, r := range rows {
		amount, err := csvAmount(r.AmountMinor, r.Currency)
		if err != nil {
			return "", "", err
		}
		householdAmount := ""
		if in := money.HouseholdAmount(r.AmountMinor, r.Currency, r.BaseAmountMinor, r.BaseCurrency, household.Currency); in != nil {
			if householdAmount, err = csvAmount(*in, household.Currency); err != nil {
				return "", "", err
			}
		}
		defect := ""
		if r.DefectNumber != nil {
			defect = fmt.Sprintf("#%d %s", *r.DefectNumber, or(r.DefectTitle, ""))
		}
		names := make([]string, len(tags[r.ID]))
		for i, t := range tags[r.ID] {
			names[i] = t.Name
		}
		out.WriteString(strings.Join([]string{r.Date, csvField(r.Title), amount, r.Currency, r.Category, csvField(or(r.Payee, "")),
			csvField(or(r.PaidByName, "")), r.SplitMode, strconv.FormatBool(r.CountsAsExpense), r.Deductible,
			csvField(or(r.AssetName, "")), csvField(or(r.RoomName, "")), csvField(defect), csvField(or(r.Notes, "")), r.Source, r.ID,
			csvField(r.BookName), csvField(strings.Join(names, ", ")), or(r.ExchangeRate, ""), householdAmount,
			csvField(strings.Join(payers[r.ID], ", "))}, ";") + "\r\n")
	}
	return name + ".csv", out.String(), nil
}
