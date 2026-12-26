package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

type linkedPart struct {
	Part row.Part
	Qty  int64
}

func ListAssetParts(c *app.Ctx, assetID string, q contract.PaginationQuery) (out contract.Page[contract.AssetPart], err error) {
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return out, err
	}
	parts, err := db.Query[row.Part](c.DB, "SELECT "+row.PartTable.Cols("p")+" FROM asset_parts l JOIN parts p ON p.id = l.part_id"+
		" WHERE l.asset_id = ? ORDER BY p.name, p.id", assetID)
	if err != nil {
		return out, err
	}
	return paginate(parts, q.Cursor, q.Limit, func(p row.Part) contract.AssetPart {
		return contract.AssetPart{AssetID: assetID, PartID: p.ID, Part: wirePart(p)}
	})
}

func LinkAssetPart(c *app.Ctx, assetID string, in contract.LinkAssetPartRequest) (out contract.AssetPart, err error) {
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return out, err
	}
	part, err := getPart(c, in.PartID)
	if err != nil {
		return out, err
	}
	_, err = db.Insert[row.AssetPart](c.DB, db.Set{"asset_id": assetID, "part_id": in.PartID})
	if db.IsUnique(err) {
		return out, app.Conflict("This part is already linked to the asset")
	}
	return contract.AssetPart{AssetID: assetID, PartID: in.PartID, Part: part}, err
}

func UnlinkAssetPart(c *app.Ctx, assetID, partID string) error {
	n, err := db.Delete[row.AssetPart](c.DB, "WHERE asset_id = ? AND part_id = ?", assetID, partID)
	if err != nil || n == 0 {
		return orNotFound(err, "Link")
	}
	return nil
}

func ListTaskParts(c *app.Ctx, taskID string, q contract.PaginationQuery) (out contract.Page[contract.TaskPart], err error) {
	if err := assertExists[row.Task](c, taskID, "Task"); err != nil {
		return out, err
	}
	links, err := db.Query[linkedPart](c.DB, "SELECT "+row.PartTable.Cols("p")+", l.qty FROM task_parts l"+
		" JOIN parts p ON p.id = l.part_id WHERE l.task_id = ? ORDER BY p.name, p.id", taskID)
	if err != nil {
		return out, err
	}
	return paginate(links, q.Cursor, q.Limit, func(l linkedPart) contract.TaskPart {
		return contract.TaskPart{TaskID: taskID, PartID: l.Part.ID, Qty: l.Qty, Part: wirePart(l.Part)}
	})
}

func LinkTaskPart(c *app.Ctx, taskID string, in contract.LinkTaskPartRequest) (out contract.TaskPart, err error) {
	if err := assertExists[row.Task](c, taskID, "Task"); err != nil {
		return out, err
	}
	part, err := getPart(c, in.PartID)
	if err != nil {
		return out, err
	}
	_, err = db.Insert[row.TaskPart](c.DB, db.Set{"task_id": taskID, "part_id": in.PartID, "qty": in.Qty})
	if db.IsUnique(err) {
		return out, app.Conflict("This part is already linked to the task")
	}
	return contract.TaskPart{TaskID: taskID, PartID: in.PartID, Qty: in.Qty, Part: part}, err
}

func UpdateTaskPart(c *app.Ctx, taskID, partID string, in contract.UpdateTaskPartRequest) (out contract.TaskPart, err error) {
	links, err := db.Update[row.TaskPart](c.DB, db.Set{"qty": in.Qty}, "WHERE task_id = ? AND part_id = ?", taskID, partID)
	if err != nil || len(links) == 0 {
		return out, orNotFound(err, "Link")
	}
	part, err := getPart(c, partID)
	return contract.TaskPart{TaskID: taskID, PartID: partID, Qty: in.Qty, Part: part}, err
}

func UnlinkTaskPart(c *app.Ctx, taskID, partID string) error {
	n, err := db.Delete[row.TaskPart](c.DB, "WHERE task_id = ? AND part_id = ?", taskID, partID)
	if err != nil || n == 0 {
		return orNotFound(err, "Link")
	}
	return nil
}
