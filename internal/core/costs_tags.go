package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const costTagTaken = "A tag with this name already exists"

type costTagRecord struct {
	row.CostTag
	EntryCount int64
}

func costTags(c *app.Ctx, where string, args ...any) ([]contract.CostTag, error) {
	rows, err := db.Query[costTagRecord](c.DB, "SELECT "+row.CostTagTable.Cols("t")+`,
		(SELECT count(*) FROM cost_entry_tags x WHERE x.tag_id = t.id)
		FROM cost_tags t `+where+" ORDER BY lower(t.name), t.id", args...)
	return mapSlice(rows, func(r costTagRecord) contract.CostTag { return wire[contract.CostTag](r) }), err
}

func ListCostTags(c *app.Ctx) (contract.ListCostTagsResponse, error) {
	items, err := costTags(c, "")
	return contract.ListCostTagsResponse{Items: items}, err
}

func GetCostTag(c *app.Ctx, id string) (contract.CostTag, error) {
	items, err := costTags(c, "WHERE t.id = ?", id)
	if err != nil || len(items) == 0 {
		return contract.CostTag{}, orNotFound(err, "Cost tag")
	}
	return items[0], nil
}

// getCostTagRow is a tag a query names: a missing one is a 404, not an empty answer.
func getCostTagRow(c *app.Ctx, id string) (row.CostTag, error) {
	r, err := db.Get[row.CostTag](c.DB, id)
	if err != nil || r == nil {
		return row.CostTag{}, orNotFound(err, "Cost tag")
	}
	return *r, nil
}

// costTagNameTaken compares names here: SQLite's lower() and so the unique index fold ASCII only, and "Übernachtung" would
// otherwise live next to "übernachtung".
func costTagNameTaken(c *app.Ctx, name, exceptID string) error {
	tags, err := db.List[row.CostTag](c.DB, "")
	if err != nil {
		return err
	}
	wanted := js.NameKey(name)
	if slices.ContainsFunc(tags, func(t row.CostTag) bool { return t.ID != exceptID && js.NameKey(t.Name) == wanted }) {
		return app.Conflict(costTagTaken)
	}
	return nil
}

func CreateCostTag(c *app.Ctx, in contract.CreateCostTagRequest) (out contract.CostTag, err error) {
	err = c.Tx(func() error {
		if err := costTagNameTaken(c, in.Name, ""); err != nil {
			return err
		}
		if n, err := db.Count[row.CostTag](c.DB, ""); err != nil {
			return err
		} else if n >= contract.MaxCostTags {
			return app.Conflict("There are 200 tags already; delete one you do not use first")
		}
		created, err := db.Insert[row.CostTag](c.DB, db.Set{"name": in.Name, "color": or(in.Color, "gray")})
		if db.IsUnique(err) {
			return app.Conflict(costTagTaken)
		}
		if err != nil {
			return err
		}
		out, err = GetCostTag(c, created.ID)
		return err
	})
	return out, err
}

func UpdateCostTag(c *app.Ctx, id string, patch contract.UpdateCostTagRequest) (out contract.CostTag, err error) {
	err = c.Tx(func() error {
		if _, err := getCostTagRow(c, id); err != nil {
			return err
		}
		if patch.Name != nil {
			if err := costTagNameTaken(c, *patch.Name, id); err != nil {
				return err
			}
		}
		_, err := db.Update[row.CostTag](c.DB, db.From(patch), "WHERE id = ?", id)
		if db.IsUnique(err) {
			return app.Conflict(costTagTaken)
		}
		if err != nil {
			return err
		}
		out, err = GetCostTag(c, id)
		return err
	})
	return out, err
}

// DeleteCostTag: the entries that carried it stay, without it.
func DeleteCostTag(c *app.Ctx, id string) error { return deleteByID[row.CostTag](c, id, "Cost tag") }

// requireTagIDs is the given tags, each once in the order given; one that names no tag is a 400.
func requireTagIDs(c *app.Ctx, ids []string) ([]string, error) {
	unique := distinct(ids)
	if len(unique) == 0 {
		return unique, nil
	}
	n, err := db.Count[row.CostTag](c.DB, "WHERE id IN (?)", db.In(unique))
	if err != nil {
		return nil, err
	}
	if n != int64(len(unique)) {
		return nil, app.InvalidField("tagIds", "A tag does not exist")
	}
	return unique, nil
}

func writeEntryTags(c *app.Ctx, entryID string, tagIDs []string) error {
	if _, err := db.Delete[row.CostEntryTag](c.DB, "WHERE entry_id = ?", entryID); err != nil {
		return err
	}
	for _, tagID := range tagIDs {
		if _, err := db.Insert[row.CostEntryTag](c.DB, db.Set{"entry_id": entryID, "tag_id": tagID}); err != nil {
			return err
		}
	}
	return nil
}

// tagsOfEntries is the tags of each of the entries, by name; an entry without tags has no key.
func tagsOfEntries(c *app.Ctx, ids []string) (map[string][]contract.CostTagRef, error) {
	rows, err := db.Query[struct {
		EntryID string
		contract.CostTagRef
	}](c.DB, `SELECT x.entry_id, t.id, t.name, t.color FROM cost_entry_tags x JOIN cost_tags t ON t.id = x.tag_id
		WHERE x.entry_id IN (SELECT value FROM json_each(?)) ORDER BY lower(t.name), t.id`, db.JSON{V: ids})
	out := map[string][]contract.CostTagRef{}
	for _, r := range rows {
		out[r.EntryID] = append(out[r.EntryID], r.CostTagRef)
	}
	return out, err
}
