package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

const movementsInDetail = 20

func wirePart(r row.Part) contract.Part {
	out := wire[contract.Part](r, "LowStock", "NotesHTML")
	out.LowStock = r.StockCount < r.MinStock
	return out
}

func partWithHTML(r row.Part) contract.Part {
	out := wirePart(r)
	out.NotesHTML = noteHTML(r.Notes)
	return out
}

func getPartRow(c *app.Ctx, id string) (row.Part, error) {
	r, err := db.Get[row.Part](c.DB, id)
	if err != nil || r == nil {
		return row.Part{}, orNotFound(err, "Part")
	}
	return *r, nil
}

func getPart(c *app.Ctx, id string) (contract.Part, error) {
	r, err := getPartRow(c, id)
	if err != nil {
		return contract.Part{}, err
	}
	return wirePart(r), nil
}

func ListParts(c *app.Ctx, q contract.ListPartsQuery) (contract.Page[contract.Part], error) {
	var f db.Filter
	if q.IncludeArchived == nil || !*q.IncludeArchived {
		f.Add("archived_at IS NULL")
	}
	if text := filled(q.Q); text != nil {
		p := likePattern(*text)
		f.Add(`lower(name) LIKE ? ESCAPE '\' OR lower(part_number) LIKE ? ESCAPE '\' OR lower(supplier) LIKE ? ESCAPE '\'`, p, p, p)
	}
	if id := filled(q.AssetID); id != nil {
		f.Add("id IN (SELECT part_id FROM asset_parts WHERE asset_id = ?)", *id)
	}
	if id := filled(q.TaskID); id != nil {
		f.Add("id IN (SELECT part_id FROM task_parts WHERE task_id = ?)", *id)
	}
	if q.LowStock != nil && *q.LowStock {
		f.Add("stock_count < min_stock")
	}
	rows, err := db.List[row.Part](c.DB, f.Where()+" ORDER BY lower(name), id", f.Args...)
	if err != nil {
		return contract.Page[contract.Part]{}, err
	}
	return paginate(rows, q.Cursor, q.Limit, wirePart)
}

type movementRow struct {
	contract.PartMovement
	Rowid int64
}

func queryMovements(c *app.Ctx, where string, args ...any) ([]movementRow, error) {
	return db.Query[movementRow](c.DB, "SELECT m.id, m.part_id, m.delta, m.reason, m.user_id, coalesce(u.display_name, u.username),"+
		" m.completion_id, m.note, m.at, m.rowid FROM part_movements m LEFT JOIN users u ON u.id = m.user_id "+where, args...)
}

func wireMovements(rows []movementRow) []contract.PartMovement {
	return mapSlice(rows, func(r movementRow) contract.PartMovement { return r.PartMovement })
}

type movementCursor struct {
	T int64 `json:"t"`
	R int64 `json:"r"`
}

// ListPartMovements is newest first, in keyset pages on (at, rowid).
func ListPartMovements(c *app.Ctx, partID string, q contract.PaginationQuery) (out contract.Page[contract.PartMovement], err error) {
	if err := assertExists[row.Part](c, partID, "Part"); err != nil {
		return out, err
	}
	var f db.Filter
	f.Add("m.part_id = ?", partID)
	if cursor := filled(q.Cursor); cursor != nil {
		at, err := app.DecodeCursor[movementCursor](*cursor)
		if err != nil {
			return out, err
		}
		f.Add("m.at < ? OR (m.at = ? AND m.rowid < ?)", at.T, at.T, at.R)
	}
	rows, err := queryMovements(c, f.Where()+" ORDER BY m.at DESC, m.rowid DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	page, next := app.PageOf(rows, q.Limit, func(r movementRow) any { return movementCursor{int64(r.At), r.Rowid} })
	return contract.Page[contract.PartMovement]{Items: wireMovements(page), NextCursor: next}, nil
}

func GetPartDetail(c *app.Ctx, id string) (out contract.PartDetail, err error) {
	r, err := getPartRow(c, id)
	if err != nil {
		return out, err
	}
	out.Part = partWithHTML(r)
	if out.Assets, err = db.Query[contract.PartDetailAsset](c.DB, "SELECT a.id, a.name FROM asset_parts l"+
		" JOIN assets a ON a.id = l.asset_id WHERE l.part_id = ? ORDER BY a.name, a.id", id); err != nil {
		return out, err
	}
	if out.Tasks, err = db.Query[contract.PartDetailTask](c.DB, "SELECT t.id, t.title, l.qty FROM task_parts l"+
		" JOIN tasks t ON t.id = l.task_id WHERE l.part_id = ? AND t.archived_at IS NULL ORDER BY t.title, t.id", id); err != nil {
		return out, err
	}
	recent, err := queryMovements(c, "WHERE m.part_id = ? ORDER BY m.at DESC, m.rowid DESC LIMIT ?", id, movementsInDetail)
	out.RecentMovements = wireMovements(recent)
	return out, err
}

type movement struct {
	delta        int64
	reason       string
	userID       *string
	completionID *string
	note         *string
}

// applyMovement changes the stock and writes the movement; a `bought` movement also ends a pending order. With clamp the
// stock stops at zero and the movement records what was actually taken (the shelf count may simply be out of date);
// without it, going below zero is an error. No movement is written when nothing changes.
func applyMovement(c *app.Ctx, partID string, m movement, clamp bool) error {
	part, err := getPartRow(c, partID)
	if err != nil {
		return err
	}
	delta := m.delta
	if part.StockCount+delta < 0 {
		if !clamp {
			return app.InvalidField("delta", "Stock cannot go below zero")
		}
		delta = -part.StockCount
	}
	if delta == 0 {
		return nil
	}
	set := db.Set{"stock_count": part.StockCount + delta}
	if m.reason == "bought" {
		set["ordered_at"], set["ordered_qty"] = nil, 0
	}
	if _, err := db.Update[row.Part](c.DB, set, "WHERE id = ?", partID); err != nil {
		return err
	}
	return insertMovement(c, partID, delta, m)
}

func insertMovement(c *app.Ctx, partID string, delta int64, m movement) error {
	_, err := db.Insert[row.PartMovement](c.DB, db.Set{"part_id": partID, "delta": delta, "reason": m.reason,
		"user_id": m.userID, "completion_id": m.completionID, "note": m.note, "at": c.Instant(), "created_at": c.Instant()})
	return err
}

// BookStock is a stock movement made by hand.
func BookStock(c *app.Ctx, partID string, in contract.StockMovementRequest) (contract.Part, error) {
	m := movement{delta: in.Delta, reason: in.Reason, userID: ptr(c.User.ID), note: in.Note.V}
	if err := c.Tx(func() error { return applyMovement(c, partID, m, false) }); err != nil {
		return contract.Part{}, err
	}
	return getPart(c, partID)
}

func CreatePart(c *app.Ctx, in contract.CreatePartRequest) (out contract.Part, err error) {
	set := db.From(in)
	if in.Currency == nil {
		household, err := GetHousehold(c)
		if err != nil {
			return out, err
		}
		set["currency"] = household.Currency
	}
	var r row.Part
	err = c.Tx(func() error {
		if r, err = db.Insert[row.Part](c.DB, set); err != nil || r.StockCount <= 0 {
			return err
		}
		return insertMovement(c, r.ID, r.StockCount, movement{reason: "correction", userID: c.UserID()})
	})
	if err != nil {
		return out, err
	}
	return partWithHTML(r), nil
}

func UpdatePart(c *app.Ctx, id string, patch contract.UpdatePartRequest) (out contract.Part, err error) {
	current, err := getPartRow(c, id)
	if err != nil {
		return out, err
	}
	set := db.From(patch, "archived")
	if patch.Archived != nil {
		set["archived_at"] = archivedAt(c, *patch.Archived, current.ArchivedAt)
	}
	r, err := db.UpdateOne[row.Part](c.DB, set, "WHERE id = ?", id)
	if err != nil || r == nil {
		return out, orNotFound(err, "Part")
	}
	return partWithHTML(*r), nil
}

// DeletePart removes the part with its links and movements. Preparations that named it keep their text and lose the link
// (the column has no foreign key).
func DeletePart(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		if _, err := db.Update[row.TaskPreparation](c.DB, db.Set{"part_id": nil}, "WHERE part_id = ?", id); err != nil {
			return err
		}
		if err := deleteByID[row.Part](c, id, "Part"); err != nil {
			return err
		}
		return removeOwnedAttachments(c, "part", id)
	})
}

// MarkPartOrdered records an order (default: the reorder quantity); 0 clears it.
func MarkPartOrdered(c *app.Ctx, id string, in contract.MarkOrderedRequest) (out contract.Part, err error) {
	part, err := getPartRow(c, id)
	if err != nil {
		return out, err
	}
	qty := or(in.Qty, part.ReorderQty)
	set := db.Set{"ordered_at": c.Instant(), "ordered_qty": qty}
	if qty == 0 {
		set["ordered_at"] = nil
	}
	r, err := db.UpdateOne[row.Part](c.DB, set, "WHERE id = ?", id)
	if err != nil || r == nil {
		return out, orNotFound(err, "Part")
	}
	return wirePart(*r), nil
}
