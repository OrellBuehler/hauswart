package core

import (
	"cmp"
	"maps"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

// bookImport books the rows that are to be booked: the new tags, then the entries and the payments in the order of the
// sheet. Entries are written as insertCost books them and payments as createSettlement records them, but what each is
// checked against is read once and the rows go in by the hundred: a sheet can book 15000 entries. What the requests name
// was looked up in the same transaction.
func bookImport(c *app.Ctx, decisions []*importDecision, tags importTags, tagIDs map[string]string) (*contract.CostImportResultBooked, error) {
	booked := &contract.CostImportResultBooked{Years: []int64{}}
	for _, tag := range tags.list {
		created, err := CreateCostTag(c, contract.CreateCostTagRequest{Name: tag.Text, Color: new("gray")})
		if err != nil {
			return nil, err
		}
		tagIDs[js.NameKey(tag.Text)] = created.ID
		booked.TagsCreated++
	}
	var costs []contract.CreateCostRequest
	var payments []contract.CreateSettlementRequest
	years := map[int64]bool{}
	dated := func(date string) {
		year, _, _ := dates.Parse(date)
		years[int64(year)] = true
	}
	for _, d := range decisions {
		switch {
		case d.action == contract.CostImportRowActionPayment && d.plan.payment != nil:
			payments = append(payments, d.plan.payment.request)
			dated(*d.plan.payment.request.Date)
		case d.action == contract.CostImportRowActionEntry:
			ids := mapSlice(d.plan.tags, func(name string) string { return tagIDs[js.NameKey(name)] })
			for _, e := range d.insert {
				request := e.request
				request.TagIDs = ids
				costs = append(costs, request)
				dated(*request.Date)
			}
		}
	}
	if err := insertImportedCosts(c, costs); err != nil {
		return nil, err
	}
	if err := insertImportedPayments(c, payments); err != nil {
		return nil, err
	}
	booked.Entries, booked.Payments = int64(len(costs)), int64(len(payments))
	booked.Years = append(booked.Years, slices.Sorted(maps.Keys(years))...)
	return booked, nil
}

// insertRows writes rows of one table with a statement for every 200 of them. Every row has the same columns.
func insertRows(c *app.Ctx, table string, rows []db.Set) error {
	for part := range slices.Chunk(rows, 200) {
		columns := slices.Sorted(maps.Keys(part[0]))
		args := make([]any, 0, len(part)*len(columns))
		for _, r := range part {
			for _, column := range columns {
				args = append(args, r[column])
			}
		}
		values := "(?" + strings.Repeat(", ?", len(columns)-1) + ")"
		if _, err := c.DB.Exec("INSERT INTO "+table+" ("+strings.Join(columns, ", ")+") VALUES "+
			values+strings.Repeat(", "+values, len(part)-1), args...); err != nil {
			return err
		}
	}
	return nil
}

// insertImportedCosts books the entries of an import: each names its book, date, currency and split, and at most one
// member who paid.
func insertImportedCosts(c *app.Ctx, requests []contract.CreateCostRequest) error {
	members, err := loadRoster(c, nil)
	if err != nil {
		return err
	}
	type place struct {
		ID              string
		AssetID, RoomID *string
	}
	named := []string{}
	for _, in := range requests {
		if in.DefectID.V != nil {
			named = append(named, *in.DefectID.V)
		}
	}
	places, err := db.Query[place](c.DB, "SELECT id, asset_id, room_id FROM defects WHERE id IN (SELECT value FROM json_each(?))",
		db.JSON{V: distinct(named)})
	if err != nil {
		return err
	}
	defects := byID(places, func(p place) string { return p.ID })
	offers, err := db.Query[string](c.DB, "SELECT DISTINCT user_id FROM finance_suggestions WHERE kind = 'cost' AND status = 'pending'")
	if err != nil {
		return err
	}

	var entries, shares, tags []db.Set
	var offered []string
	for _, in := range requests {
		split, err := resolveSplit(members, *in.SplitMode,
			splitRequest{shareAmounts: in.ShareAmounts, participantIDs: in.ParticipantIDs}, in.AmountMinor, nil)
		if err != nil {
			return err
		}
		id := db.NewID()
		asset, room := in.AssetID.V, in.RoomID.V
		if in.DefectID.V != nil {
			defect := defects[*in.DefectID.V]
			asset, room = cmp.Or(asset, defect.AssetID), cmp.Or(room, defect.RoomID)
		}
		entries = append(entries, db.Set{
			"id": id, "book_id": *in.BookID, "date": *in.Date, "title": in.Title, "amount_minor": in.AmountMinor,
			"currency": *in.Currency, "category": in.Category, "asset_id": asset, "room_id": room, "defect_id": in.DefectID.V,
			"payee": in.Payee.V, "notes": in.Notes.V, "paid_by_user_id": in.PaidByUserID.V, "split_mode": *in.SplitMode,
			"counts_as_expense": or(in.CountsAsExpense, contract.CostCategoryCountsAsExpense[in.Category]),
			"deductible":        cmp.Or(in.Deductible, contract.CostDeductibleUnknown), "source": contract.CostSourceManual,
			"created_by": c.UserID(), "idempotency_key": in.IdempotencyKey, "review_needed": false,
			"created_at": c.Instant(), "updated_at": c.Instant(),
		})
		for _, s := range split {
			userID, participantID := personRef{s.UserID, s.Outside}.columns()
			shares = append(shares, db.Set{
				"entry_id": id, "user_id": userID, "participant_id": participantID, "share_bps": s.ShareBPS, "share_minor": s.ShareMinor,
			})
		}
		for _, tag := range distinct(in.TagIDs) {
			tags = append(tags, db.Set{"entry_id": id, "tag_id": tag})
		}
		if payer := in.PaidByUserID.V; payer != nil && slices.Contains(offers, *payer) {
			offered = append(offered, id)
		}
	}
	if err := cmp.Or(insertRows(c, "cost_entries", entries), insertRows(c, "cost_entry_shares", shares),
		insertRows(c, "cost_entry_tags", tags)); err != nil {
		return err
	}
	// The transaction an entry stands for may be waiting in the payer's inbox, as when it is booked by hand.
	for _, id := range offered {
		entry, err := db.Get[row.CostEntry](c.DB, id)
		if err != nil {
			return err
		}
		if _, err := linkWaitingOffer(c, *entry); err != nil {
			return err
		}
	}
	return nil
}

func insertImportedPayments(c *app.Ctx, requests []contract.CreateSettlementRequest) error {
	return insertRows(c, "settlements", mapSlice(requests, func(in contract.CreateSettlementRequest) db.Set {
		return db.Set{
			"id": db.NewID(), "book_id": in.BookID.V, "from_user_id": in.FromUserID, "to_user_id": in.ToUserID,
			"amount_minor": in.AmountMinor, "currency": *in.Currency, "date": *in.Date, "note": in.Note.V,
			"created_by": c.UserID(), "idempotency_key": in.IdempotencyKey, "created_at": c.Instant(), "updated_at": c.Instant(),
		}
	}))
}
