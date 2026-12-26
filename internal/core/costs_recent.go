package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// RecentCategories is which categories the newest entries of each book (or of one) used and how often: what a form needs
// to put the likely ones first without reading a hundred whole entries. Every entry counts, refunds and other currencies too.
func RecentCategories(c *app.Ctx, q contract.RecentCategoriesQuery) (contract.RecentCategories, error) {
	return recentCategories(c, q.BookID, contract.RecentCategoryEntries)
}

func recentCategories(c *app.Ctx, bookID *string, entries int64) (out contract.RecentCategories, err error) {
	out = contract.RecentCategories{EntriesPerBook: entries, Items: []contract.RecentCategoriesItem{}}
	only := "1"
	var args []any
	if id := filled(bookID); id != nil {
		if _, err := getCostBookRow(c, *id); err != nil {
			return out, err
		}
		only, args = "id = ?", []any{*id}
	}
	books, err := db.List[row.CostBook](c.DB, "WHERE "+only+" ORDER BY sort_order, created_at", args...)
	if err != nil {
		return out, err
	}
	for _, book := range books {
		counts, err := db.Query[contract.RecentCategoriesItem](c.DB, `SELECT book_id, category, count(*) FROM (
				SELECT book_id, category FROM cost_entries WHERE book_id = ? ORDER BY date DESC, created_at DESC, rowid DESC LIMIT ?)
			GROUP BY category ORDER BY count(*) DESC, category`, book.ID, entries)
		if err != nil {
			return out, err
		}
		out.Items = append(out.Items, counts...)
	}
	return out, nil
}
