package core

import (
	"fmt"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// entriesWithOtherPeople counts the entries in the scope that name somebody (bearing or paying) who is not a person of
// the book: a member the group book does not have, or a person outside the household of another book.
func entriesWithOtherPeople(c *app.Ctx, scope string, args []any, r roster) (int, error) {
	named, err := db.Query[struct {
		EntryID               string
		UserID, ParticipantID *string
	}](c.DB, `SELECT x.entry_id, x.user_id, x.participant_id FROM cost_entry_shares x
			JOIN cost_entries e ON e.id = x.entry_id WHERE `+scope+`
		UNION ALL SELECT x.entry_id, x.user_id, x.participant_id FROM cost_entry_payers x
			JOIN cost_entries e ON e.id = x.entry_id WHERE `+scope+`
		UNION ALL SELECT e.id, e.paid_by_user_id, NULL FROM cost_entries e WHERE `+scope,
		append(append(append([]any{}, args...), args...), args...)...)
	entries := map[string]bool{}
	for _, n := range named {
		if n.UserID == nil && n.ParticipantID == nil {
			continue
		}
		ref := refOf(n.UserID, n.ParticipantID)
		if p, ok := r.get(ref.ID); !ok || p.Outside != ref.Outside {
			entries[n.EntryID] = true
		}
	}
	return len(entries), err
}

// bookSplitRefusal is the answer for entries split by ownership shares that were to move into a group book, in which the
// split weighs nobody.
func bookSplitRefusal(count int64) error {
	return app.InvalidFieldWith("bookId",
		fmt.Sprintf("%d of the cost entries are split by ownership shares, which a cost book with people outside the household does not have: give them another split first", count),
		map[string]any{"code": "book_split", "entryCount": count})
}

// MoveCostsToBook moves entries into another book, all or nothing. Only the ledger changes: split, payer and frozen shares
// stay. With dryRun it does everything except write.
func MoveCostsToBook(c *app.Ctx, in contract.MoveCostsToBookRequest) (out contract.MoveCostsToBookResult, err error) {
	book, err := requireOpenCostBook(c, in.BookID, "bookId")
	if err != nil {
		return out, err
	}
	ids := distinct(in.IDs)
	scope, args := "e.id IN (SELECT value FROM json_each(?))", []any{db.JSON{V: ids}}
	if in.IDs == nil {
		if err := refer[row.Asset](c, in.AssetID, "assetId", "Asset does not exist"); err != nil {
			return out, err
		}
		scope, args = "e.asset_id = ?", []any{or(in.AssetID, "")}
	}
	out = contract.MoveCostsToBookResult{BookID: book.ID, DryRun: or(in.DryRun, false)}
	err = c.Tx(func() error {
		total, err := db.Value[int64](c.DB, "SELECT count(*) FROM cost_entries e WHERE "+scope, args...)
		if err != nil {
			return err
		}
		if in.IDs != nil && total != int64(len(ids)) {
			return app.InvalidField("ids", fmt.Sprintf("%d of the cost entries do not exist", int64(len(ids))-total))
		}
		elsewhere := scope + " AND e.book_id <> ?"
		args := append(args, book.ID)
		span, err := db.QueryOne[struct {
			N           int64
			First, Last *int64
			Ownership   int64
			Classified  int64
		}](c.DB, `SELECT count(*), CAST(min(substr(e.date, 1, 4)) AS INTEGER), CAST(max(substr(e.date, 1, 4)) AS INTEGER),
			count(CASE WHEN e.split_mode = 'ownership' THEN 1 END), count(CASE WHEN e.deductible <> 'unknown' THEN 1 END)
			FROM cost_entries e WHERE `+elsewhere, args...)
		if err != nil || span == nil {
			return err
		}
		out.Moved, out.Unchanged = span.N, total-span.N
		if out.Moved == 0 {
			return nil
		}
		people, err := loadRoster(c, &book.ID)
		if err != nil {
			return err
		}
		if foreign, err := entriesWithOtherPeople(c, elsewhere, args, people); err != nil {
			return err
		} else if foreign > 0 {
			return app.InvalidFieldWith("bookId", fmt.Sprintf("%d of the cost entries name people who are not part of that cost book", foreign),
				map[string]any{"code": "book_people", "entryCount": foreign})
		}
		if people.group && span.Ownership > 0 {
			return bookSplitRefusal(span.Ownership)
		}
		out.Years = &contract.MoveCostsToBookResultYears{From: or(span.First, 0), To: or(span.Last, 0)}
		if !book.TaxRelevant {
			out.DeductibleReset = span.Classified
		}
		if out.DryRun {
			return nil
		}
		scoped := "WHERE id IN (SELECT e.id FROM cost_entries e WHERE " + elsewhere
		if out.DeductibleReset > 0 {
			if _, err := db.Update[row.CostEntry](c.DB, db.Set{"deductible": "unknown"}, scoped+" AND e.deductible <> 'unknown')", args...); err != nil {
				return err
			}
		}
		_, err = db.Update[row.CostEntry](c.DB, db.Set{"book_id": book.ID}, scoped+")", args...)
		return err
	})
	return out, err
}
