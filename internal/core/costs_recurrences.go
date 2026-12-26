package core

import (
	"cmp"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// costRecurrenceCap is how many occurrences of one recurring cost a run books.
const costRecurrenceCap = 120

const (
	costRecurrenceNoOccurrence = "The end date leaves no occurrence on or after the start date"
	costRecurrenceName         = "Recurring cost"
)

type costRecurrenceRecord struct {
	row.CostRecurrence
	BookName                        string
	AssetName, RoomName, PaidByName *string
}

// costRecurrences reads templates with the tags that still exist; a tag deleted since is simply gone from them.
func costRecurrences(c *app.Ctx, rest string, args ...any) ([]contract.CostRecurrence, error) {
	rows, err := db.Query[costRecurrenceRecord](c.DB, "SELECT "+row.CostRecurrenceTable.Cols("cr")+`,
		b.name, a.name, r.name, coalesce(u.display_name, u.username)
		FROM cost_recurrences cr JOIN cost_books b ON b.id = cr.book_id LEFT JOIN assets a ON a.id = cr.asset_id
		LEFT JOIN rooms r ON r.id = cr.room_id LEFT JOIN users u ON u.id = cr.paid_by_user_id `+rest, args...)
	if err != nil {
		return nil, err
	}
	tags, err := db.List[row.CostTag](c.DB, "ORDER BY lower(name), id")
	if err != nil {
		return nil, err
	}
	out := make([]contract.CostRecurrence, len(rows))
	for i, r := range rows {
		item := wire[contract.CostRecurrence](r, "NotesHTML", "Shares", "ParticipantIDs", "Tags")
		item.Tags = []contract.CostTagRef{}
		for _, t := range tags {
			if slices.Contains(r.TagIDs, t.ID) {
				item.Tags = append(item.Tags, contract.CostTagRef{ID: t.ID, Name: t.Name, Color: t.Color})
			}
		}
		if r.SplitMode == contract.CostSplitModeCustom && len(r.Shares) > 0 {
			if err := json.Unmarshal(r.Shares, &item.Shares); err != nil {
				return nil, err
			}
		}
		if r.SplitMode == contract.CostSplitModeEqual && r.ParticipantIDs != nil {
			item.ParticipantIDs = &r.ParticipantIDs
		}
		out[i] = item
	}
	return out, nil
}

// ListCostRecurrences: the ones that book come first, the next one up front; paused and finished ones after them by title.
func ListCostRecurrences(c *app.Ctx, q contract.ListCostRecurrencesQuery) (contract.ListCostRecurrencesResponse, error) {
	const booking = "(cr.active = 1 AND cr.next_date IS NOT NULL)"
	var where db.Filter
	if q.Active != nil {
		if *q.Active {
			where.Add(booking)
		} else {
			where.Add("cr.active = 0 OR cr.next_date IS NULL")
		}
	}
	if id := filled(q.BookID); id != nil {
		where.Add("cr.book_id = ?", *id)
	}
	items, err := costRecurrences(c, where.Where()+" ORDER BY "+booking+" DESC, CASE WHEN "+booking+
		" THEN cr.next_date END, lower(cr.title), cr.rowid", where.Args...)
	return contract.ListCostRecurrencesResponse{Items: items}, err
}

func costRecurrence(c *app.Ctx, id string) (contract.CostRecurrence, error) {
	items, err := costRecurrences(c, "WHERE cr.id = ?", id)
	if err != nil || len(items) == 0 {
		return contract.CostRecurrence{}, orNotFound(err, costRecurrenceName)
	}
	return items[0], nil
}

// GetCostRecurrence is one recurring cost with its notes rendered.
func GetCostRecurrence(c *app.Ctx, id string) (contract.CostRecurrence, error) {
	out, err := costRecurrence(c, id)
	if err == nil {
		out.NotesHTML = noteHTML(out.Notes)
	}
	return out, err
}

func costRecurrenceRow(c *app.Ctx, id string) (row.CostRecurrence, error) {
	r, err := db.Get[row.CostRecurrence](c.DB, id)
	if err != nil || r == nil {
		return row.CostRecurrence{}, orNotFound(err, costRecurrenceName)
	}
	return *r, nil
}

func costRule(r row.CostRecurrence) money.Rule {
	return money.Rule{Frequency: r.Frequency, Interval: int(r.Interval), DayOfMonth: int(r.DayOfMonth),
		StartDate: r.StartDate, EndDate: r.EndDate}
}

func templateShares(shares []contract.CostShareInput) []contract.CostPersonShareInput {
	if shares == nil {
		return nil
	}
	return mapSlice(shares, func(s contract.CostShareInput) contract.CostPersonShareInput {
		return contract.CostPersonShareInput{UserID: &s.UserID, ShareBps: s.ShareBps}
	})
}

// costTemplate is the entry an occurrence books: the template with the occurrence's date and the tags that still exist. A
// tax class means nothing in a book that is not tax relevant, which a book can become after the template was made, so
// the entry then says `unknown` and the template keeps its class for the day the book has one again.
func costTemplate(c *app.Ctx, r row.CostRecurrence, date string, tagIDs []string) (out contract.CreateCostRequest, err error) {
	if tagIDs == nil {
		tags, err := db.List[row.CostTag](c.DB, "WHERE id IN (SELECT value FROM json_each(?)) ORDER BY lower(name), id", db.JSON{V: r.TagIDs})
		if err != nil {
			return out, err
		}
		tagIDs = mapSlice(tags, func(t row.CostTag) string { return t.ID })
	}
	book, err := FindCostBook(c, r.BookID)
	if err != nil {
		return out, err
	}
	out = contract.CreateCostRequest{
		BookID: &r.BookID, Date: &date, Title: r.Title, AmountMinor: r.AmountMinor, Currency: &r.Currency, Category: r.Category,
		AssetID: schema.Maybe(r.AssetID), RoomID: schema.Maybe(r.RoomID), Payee: schema.Maybe(r.Payee), Notes: schema.Maybe(r.Notes),
		PaidByUserID: schema.Maybe(r.PaidByUserID), SplitMode: &r.SplitMode, CountsAsExpense: &r.CountsAsExpense,
		Deductible: r.Deductible, TagIDs: tagIDs,
	}
	if book != nil && !book.TaxRelevant {
		out.Deductible = contract.CostDeductibleUnknown
	}
	switch {
	case r.SplitMode == contract.CostSplitModeEqual:
		out.ParticipantIDs = r.ParticipantIDs
	case r.SplitMode == contract.CostSplitModeCustom && len(r.Shares) > 0:
		var shares []contract.CostShareInput
		if err := json.Unmarshal(r.Shares, &shares); err != nil {
			return out, err
		}
		out.Shares = templateShares(shares)
	}
	return out, nil
}

// CreateCostRecurrence saves a recurring cost. The template is checked as booking an entry from it would be, so a mistake
// shows now and not on the day it is due. What it owes already is booked right away, not at the next run.
func CreateCostRecurrence(c *app.Ctx, in contract.CreateCostRecurrenceRequest) (out contract.CostRecurrence, err error) {
	id, err := createCostRecurrence(c, in)
	if err != nil {
		return out, err
	}
	if _, _, err := bookDueCostRecurrences(c, id); err != nil {
		return out, err
	}
	return GetCostRecurrence(c, id)
}

// createCostRecurrence saves the template without booking anything and answers its id.
func createCostRecurrence(c *app.Ctx, in contract.CreateCostRecurrenceRequest) (id string, err error) {
	err = c.Tx(func() error {
		if n, err := db.Count[row.CostRecurrence](c.DB, ""); err != nil {
			return err
		} else if n >= contract.MaxCostRecurrences {
			return app.Conflict("There are 200 recurring costs already; delete one you do not use first")
		}
		var book row.CostBook
		if given := filled(in.BookID); given != nil {
			found, err := FindCostBook(c, *given)
			if err != nil {
				return err
			}
			book = or(found, book)
		} else if book, err = defaultCostBook(c); err != nil {
			return err
		}
		day, err := strconv.Atoi(in.StartDate[8:10])
		if err != nil {
			return err
		}
		rule := money.Rule{Frequency: in.Frequency, Interval: int(in.Interval), DayOfMonth: int(or(in.DayOfMonth, int64(day))),
			StartDate: in.StartDate, EndDate: in.EndDate.V}
		next := rule.First()
		if next == nil {
			return app.InvalidField("endDate", costRecurrenceNoOccurrence)
		}
		household, err := GetHousehold(c)
		if err != nil {
			return err
		}
		template := contract.CreateCostRequest{
			BookID: cmp.Or(in.BookID, &book.ID), Date: &in.StartDate, Title: in.Title, AmountMinor: in.AmountMinor,
			Currency: new(or(in.Currency, household.Currency)), Category: in.Category, AssetID: in.AssetID, RoomID: in.RoomID,
			Payee: in.Payee, Notes: in.Notes, PaidByUserID: in.PaidByUserID, SplitMode: in.SplitMode,
			Shares: templateShares(in.Shares), ParticipantIDs: in.ParticipantIDs, CountsAsExpense: in.CountsAsExpense,
			Deductible: in.Deductible, TagIDs: in.TagIDs,
		}
		if template.SplitMode == nil && book.ID != "" {
			template.SplitMode = &book.DefaultSplitMode
		}
		prepared, err := prepareCost(c, template, "")
		if err != nil {
			return err
		}
		created, err := db.Insert[row.CostRecurrence](c.DB, db.Set{
			"book_id": *template.BookID, "title": in.Title, "amount_minor": in.AmountMinor, "currency": *template.Currency,
			"category": in.Category, "asset_id": in.AssetID.V, "room_id": in.RoomID.V, "payee": in.Payee.V, "notes": in.Notes.V,
			"paid_by_user_id": in.PaidByUserID.V, "split_mode": prepared.splitMode, "shares_json": in.Shares,
			"participant_ids_json": in.ParticipantIDs, "tag_ids_json": prepared.tagIDs,
			"counts_as_expense": or(in.CountsAsExpense, contract.CostCategoryCountsAsExpense[in.Category]),
			"deductible":        cmp.Or(in.Deductible, contract.CostDeductibleUnknown), "frequency": rule.Frequency,
			"interval": rule.Interval, "day_of_month": rule.DayOfMonth, "start_date": rule.StartDate, "end_date": rule.EndDate,
			"next_date": next, "active": or(in.Active, true), "created_by": c.UserID(),
		})
		id = created.ID
		return err
	})
	return id, err
}

// UpdateCostRecurrence changes a recurring cost. The template applies to entries booked from now on. A change of the rule
// continues after the newest occurrence that was booked; pausing books nothing, and resuming skips what fell due
// meanwhile. Any change clears the last error. What is due afterwards is booked right away.
func UpdateCostRecurrence(c *app.Ctx, id string, patch contract.UpdateCostRecurrenceRequest) (out contract.CostRecurrence, err error) {
	if err := c.Tx(func() error { return updateCostRecurrence(c, id, patch) }); err != nil {
		return out, err
	}
	if _, _, err := bookDueCostRecurrences(c, id); err != nil {
		return out, err
	}
	return GetCostRecurrence(c, id)
}

func updateCostRecurrence(c *app.Ctx, id string, patch contract.UpdateCostRecurrenceRequest) error {
	current, err := costRecurrenceRow(c, id)
	if err != nil {
		return err
	}
	merged := current
	merged.SplitMode = or(patch.SplitMode, current.SplitMode)
	switch {
	case patch.Shares != nil:
		if merged.SplitMode != contract.CostSplitModeCustom {
			return app.InvalidField("shares", "Shares are only allowed for a custom split")
		}
		raw, err := json.Marshal(patch.Shares)
		if err != nil {
			return err
		}
		merged.Shares, merged.ParticipantIDs = jsontext.Value(raw), nil
	case patch.ParticipantIDs != nil:
		if merged.SplitMode != contract.CostSplitModeEqual {
			return app.InvalidField("participantIds", "Participants are only allowed for an equal split")
		}
		merged.ParticipantIDs, merged.Shares = patch.ParticipantIDs, nil
	case patch.SplitMode != nil && merged.SplitMode != contract.CostSplitModeCustom:
		merged.ParticipantIDs, merged.Shares = nil, nil
	case patch.SplitMode != nil && current.SplitMode != contract.CostSplitModeCustom:
		return app.InvalidField("shares", "Shares are required for a custom split")
	}
	if patch.TagIDs != nil {
		if merged.TagIDs, err = requireTagIDs(c, patch.TagIDs); err != nil {
			return err
		}
	}
	merged.BookID = or(patch.BookID, current.BookID)
	merged.Title, merged.AmountMinor = or(patch.Title, current.Title), or(patch.AmountMinor, current.AmountMinor)
	merged.Currency, merged.Category = or(patch.Currency, current.Currency), or(patch.Category, current.Category)
	merged.Payee, merged.Notes = patch.Payee.Or(current.Payee), patch.Notes.Or(current.Notes)
	merged.AssetID, merged.RoomID = patch.AssetID.Or(current.AssetID), patch.RoomID.Or(current.RoomID)
	merged.PaidByUserID, merged.EndDate = patch.PaidByUserID.Or(current.PaidByUserID), patch.EndDate.Or(current.EndDate)
	merged.Frequency, merged.StartDate = or(patch.Frequency, current.Frequency), or(patch.StartDate, current.StartDate)
	merged.Interval, merged.DayOfMonth = or(patch.Interval, current.Interval), or(patch.DayOfMonth, current.DayOfMonth)

	// As for an entry: a tax class means nothing in a book that is not tax relevant, so a template moved there starts over.
	target, err := FindCostBook(c, merged.BookID)
	if err != nil {
		return err
	}
	merged.Deductible = or(patch.Deductible, current.Deductible)
	if patch.Deductible == nil && changes(patch.BookID, current.BookID) && target != nil && !target.TaxRelevant {
		merged.Deductible = contract.CostDeductibleUnknown
	}
	// A new category brings its own default for "counts as an expense", unless the person chose another.
	counts := contract.CostCategoryCountsAsExpense
	if patch.CountsAsExpense != nil {
		merged.CountsAsExpense = *patch.CountsAsExpense
	} else if merged.Category != current.Category && current.CountsAsExpense == counts[current.Category] {
		merged.CountsAsExpense = counts[merged.Category]
	}

	if merged.EndDate != nil && *merged.EndDate < merged.StartDate {
		return app.InvalidField("endDate", "The end date must not be before the start date")
	}
	if patch.BookID != nil || patch.Title != nil || patch.AmountMinor != nil || patch.Currency != nil || patch.Category != nil ||
		patch.AssetID.Set || patch.RoomID.Set || patch.Payee.Set || patch.Notes.Set || patch.PaidByUserID.Set ||
		patch.SplitMode != nil || patch.Shares != nil || patch.ParticipantIDs != nil || patch.TagIDs != nil ||
		patch.CountsAsExpense != nil || patch.Deductible != nil {
		// The stored tags as they are: one deleted since is refused until the request names the tags anew.
		template, err := costTemplate(c, merged, merged.StartDate, merged.TagIDs)
		if err != nil {
			return err
		}
		template.Deductible = merged.Deductible
		if _, err := prepareCost(c, template, current.Deductible); err != nil {
			return err
		}
	}

	ruleChanged := changes(patch.Frequency, current.Frequency) || changes(patch.Interval, current.Interval) ||
		changes(patch.DayOfMonth, current.DayOfMonth) || changes(patch.StartDate, current.StartDate) ||
		(patch.EndDate.Set && !same(patch.EndDate.V, current.EndDate))
	resumed := or(patch.Active, false) && !current.Active
	if ruleChanged || resumed {
		rule, last := costRule(merged), current.LastOccurrenceDate
		if last == nil {
			merged.NextDate = rule.First()
		} else {
			merged.NextDate = rule.NextAfter(*last)
		}
		if resumed && merged.NextDate != nil && *merged.NextDate < c.Today {
			merged.NextDate = rule.NextOnOrAfter(c.Today)
		}
		if merged.NextDate == nil && last == nil {
			return app.InvalidField("endDate", costRecurrenceNoOccurrence)
		}
	}

	set := db.From(patch, "shares", "participantIds", "tagIds")
	set["split_mode"], set["shares_json"] = merged.SplitMode, merged.Shares
	set["participant_ids_json"], set["tag_ids_json"] = merged.ParticipantIDs, merged.TagIDs
	set["deductible"], set["counts_as_expense"] = merged.Deductible, merged.CountsAsExpense
	set["next_date"], set["last_error"] = merged.NextDate, nil
	_, err = db.Update[row.CostRecurrence](c.DB, set, "WHERE id = ?", id)
	return err
}

// DeleteCostRecurrence: the entries it booked stay, no longer tied to it.
func DeleteCostRecurrence(c *app.Ctx, id string) error {
	return deleteByID[row.CostRecurrence](c, id, costRecurrenceName)
}

// bookOccurrence books one occurrence and moves the series on, in one transaction, and answers the new entry's id. An
// occurrence that has an entry already books nothing ("") and the series still moves on, so a run that was cut short
// books each occurrence once.
func bookOccurrence(c *app.Ctx, r row.CostRecurrence, date string) (id string, err error) {
	err = c.Tx(func() error {
		booked, err := db.Count[row.CostEntry](c.DB, "WHERE recurrence_id = ? AND recurrence_date = ?", r.ID, date)
		if err != nil {
			return err
		}
		if booked == 0 {
			template, err := costTemplate(c, r, date, nil)
			if err != nil {
				return err
			}
			if id, err = insertCost(c, NewCost{CreateCostRequest: template, CreatedBy: r.CreatedBy, RecurrenceID: &r.ID, RecurrenceDate: &date}); err != nil {
				return err
			}
		}
		_, err = db.Update[row.CostRecurrence](c.DB, db.Set{"last_occurrence_date": date, "next_date": costRule(r).NextAfter(date),
			"last_error": nil}, "WHERE id = ?", r.ID)
		return err
	})
	return id, err
}

// recordFailure keeps why a recurring cost could not book. The job tries again at every run, so the failure is logged
// when it begins or its reason changes, not every time for as long as it lasts.
func recordFailure(c *app.Ctx, r row.CostRecurrence, cause error) error {
	book, err := FindCostBook(c, r.BookID)
	if err != nil {
		return err
	}
	code := "failed"
	if book != nil && book.ArchivedAt != nil {
		code = "book_archived"
	}
	if or(r.LastError, "") == code {
		return nil
	}
	logs.Error("costs.recurrence_failed", cause, "code", code)
	_, err = db.Update[row.CostRecurrence](c.DB, db.Set{"last_error": code}, "WHERE id = ?", r.ID)
	return err
}

// bookDueCostRecurrences books every occurrence of the active recurring costs up to today, oldest first, so a server that
// was down for a while books each one it missed, once. One that fails records why on itself, keeps its place and does
// not hold up the others. id limits the run to one, "" is all.
func bookDueCostRecurrences(c *app.Ctx, id string) (booked, failed int64, err error) {
	var where db.Filter
	where.Add("active = 1 AND next_date IS NOT NULL AND next_date <= ?", c.Today)
	if id != "" {
		where.Add("id = ?", id)
	}
	due, err := db.List[row.CostRecurrence](c.DB, where.Where()+" ORDER BY next_date, rowid", where.Args...)
	if err != nil {
		return 0, 0, err
	}
	for _, r := range due {
		for i := 0; i < costRecurrenceCap && r.NextDate != nil && *r.NextDate <= c.Today; i++ {
			entry, err := bookOccurrence(c, r, *r.NextDate)
			if err != nil {
				failed++
				if err := recordFailure(c, r, err); err != nil {
					return booked, failed, err
				}
				break
			}
			if entry != "" {
				booked++
			}
			if r, err = costRecurrenceRow(c, r.ID); err != nil {
				return booked, failed, err
			}
		}
	}
	return booked, failed, nil
}

// BookDueCostRecurrences is the job: what fell due is booked within minutes of the household's midnight.
func BookDueCostRecurrences(c *app.Ctx) error {
	_, _, err := bookDueCostRecurrences(c, "")
	return err
}

// RunCostRecurrence books the next occurrence if it is due: exactly one, so a series that is behind needs several calls.
// Nothing is booked for a paused or finished one or one whose next occurrence is still ahead. A failure is recorded like
// in a run and then answered.
func RunCostRecurrence(c *app.Ctx, id string) (out contract.CostRecurrenceRun, err error) {
	r, err := costRecurrenceRow(c, id)
	if err != nil {
		return out, err
	}
	if r.Active && r.NextDate != nil && *r.NextDate <= c.Today {
		entryID, err := bookOccurrence(c, r, *r.NextDate)
		if err != nil {
			return out, cmp.Or(recordFailure(c, r, err), err)
		}
		if entryID != "" {
			entry, err := costByID(c, entryID)
			if err != nil {
				return out, err
			}
			out.Entry = new(wireCost(c, entry))
		}
	}
	out.Recurrence, err = costRecurrence(c, id)
	return out, err
}
