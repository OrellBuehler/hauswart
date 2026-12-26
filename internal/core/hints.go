package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type hintRecord struct {
	row.AssetHint
	AssetName    string
	TaskTitle    *string
	CommentCount int64
}

func queryHints(c *app.Ctx, where string, args ...any) ([]contract.Hint, error) {
	records, err := db.Query[hintRecord](c.DB, "SELECT "+row.AssetHintTable.Cols("h")+", a.name, t.title, "+commentCount("asset_hint", "h.id")+
		" FROM asset_hints h JOIN assets a ON a.id = h.asset_id LEFT JOIN tasks t ON t.id = h.task_id "+where+
		" ORDER BY lower(a.name), a.id, h.pinned DESC, h.sort_order, h.created_at, h.id", args...)
	if err != nil {
		return nil, err
	}
	out := make([]contract.Hint, len(records))
	for i, r := range records {
		out[i] = wire[contract.Hint](r, "Reaction")
		if r.Reaction == nil {
			continue
		}
		reaction, err := schema.Stored[contract.SignalReaction](contract.SignalReactionSchema, r.Reaction, "hint reaction")
		if err != nil {
			return nil, err
		}
		out[i].Reaction = &reaction
	}
	return out, nil
}

func ListHints(c *app.Ctx, q contract.ListHintsQuery) (contract.Page[contract.Hint], error) {
	var f db.Filter
	f.Add("a.archived_at IS NULL")
	if filled(q.AssetID) != nil {
		f.Add("h.asset_id = ?", *q.AssetID)
	}
	if q.Kind != nil {
		f.Add("h.kind = ?", *q.Kind)
	}
	if or(q.Reactive, false) {
		f.Add("h.reaction IS NOT NULL")
	}
	hints, err := queryHints(c, f.Where(), f.Args...)
	if err != nil {
		return contract.Page[contract.Hint]{}, err
	}
	return app.Paginate(hints, q.Cursor, q.Limit)
}

func ListAssetHints(c *app.Ctx, assetID string, q contract.PaginationQuery) (contract.Page[contract.Hint], error) {
	var none contract.Page[contract.Hint]
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return none, err
	}
	hints, err := queryHints(c, "WHERE h.asset_id = ?", assetID)
	if err != nil {
		return none, err
	}
	return app.Paginate(hints, q.Cursor, q.Limit)
}

func GetHint(c *app.Ctx, id string) (contract.Hint, error) {
	hints, err := queryHints(c, "WHERE h.id = ?", id)
	if err != nil || len(hints) == 0 {
		return contract.Hint{}, orNotFound(err, "Hint")
	}
	return hints[0], nil
}

// assertHintRefs: the task and the people a reaction tells have to exist.
func assertHintRefs(c *app.Ctx, taskID *string, reaction *contract.SignalReaction) error {
	if err := refer[row.Task](c, taskID, "taskId", "Task does not exist"); err != nil {
		return err
	}
	if reaction == nil {
		return nil
	}
	ids, listed := reaction.Notify.([]any)
	if !listed {
		return nil
	}
	ids = distinct(ids)
	found, err := db.Count[row.User](c.DB, "WHERE id IN (?)", db.In(ids))
	if err == nil && found < int64(len(ids)) {
		return app.InvalidField("reaction", "A user to notify does not exist")
	}
	return err
}

func CreateHint(c *app.Ctx, assetID string, body contract.CreateHintRequest) (contract.Hint, error) {
	var id string
	err := c.Tx(func() error {
		if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
			return err
		}
		if err := assertHintRefs(c, body.TaskID.V, body.Reaction.V); err != nil {
			return err
		}
		set := db.From(body)
		set["asset_id"] = assetID
		if body.SortOrder == nil {
			next, err := db.Value[int64](c.DB, "SELECT coalesce(max(sort_order), -1) + 1 FROM asset_hints WHERE asset_id = ?", assetID)
			if err != nil {
				return err
			}
			set["sort_order"] = next
		}
		hint, err := db.Insert[row.AssetHint](c.DB, set)
		if id = hint.ID; err != nil || body.Reaction.V == nil {
			return err
		}
		return signalNeedsChanged(c)
	})
	if err != nil {
		return contract.Hint{}, err
	}
	return GetHint(c, id)
}

func UpdateHint(c *app.Ctx, id string, patch contract.UpdateHintRequest) (contract.Hint, error) {
	err := c.Tx(func() error {
		if err := assertExists[row.AssetHint](c, id, "Hint"); err != nil {
			return err
		}
		if err := assertHintRefs(c, patch.TaskID.V, patch.Reaction.V); err != nil {
			return err
		}
		if _, err := db.Update[row.AssetHint](c.DB, db.From(patch), "WHERE id = ?", id); err != nil || patch.Reaction.V == nil {
			return err
		}
		return signalNeedsChanged(c)
	})
	if err != nil {
		return contract.Hint{}, err
	}
	return GetHint(c, id)
}

func DeleteHint(c *app.Ctx, id string) error {
	if err := deleteByID[row.AssetHint](c, id, "Hint"); err != nil {
		return err
	}
	return removeOwnedAttachments(c, "asset_hint", id)
}
