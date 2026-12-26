package mcp

import (
	"fmt"
	"slices"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func partRef() kind { return str().desc("Part id, name or part number, from list_parts") }

func optCount() kind { return integer().opt() }

func partRow(p contract.Part) row {
	var orderedAt any
	if p.OrderedAt != nil {
		orderedAt = p.OrderedAt.ISO()[:10]
	}
	return row{
		{"id", p.ID},
		{"name", p.Name},
		{"partNumber", p.PartNumber},
		{"supplier", p.Supplier},
		{"stock", p.StockCount},
		{"minStock", count(p.MinStock)},
		{"lowStock", flag(p.LowStock)},
		{"reorderQty", p.ReorderQty},
		{"leadTimeDays", p.LeadTimeDays},
		{"onOrder", count(p.OrderedQty)},
		{"orderedAt", orderedAt},
		{"notes", p.Notes},
		{"archived", flag(p.ArchivedAt != nil)},
	}
}

var listParts = &tool{
	name:        "list_parts",
	title:       "List spare parts",
	description: "Spare parts and consumables (filter cartridges, seals, bulbs) with stock, minimum stock and what is on order. Filter by q (name, part number, supplier), asset (id or name) the part belongs to, or lowStock (below minimum). orderNow: true returns instead the shopping list: parts that must be ordered now for upcoming tasks, with order-by dates and shop links. Archived parts are hidden unless includeArchived.",
	mode:        reading,
	input: fields{
		{"q", str().trim().opt()},
		{"asset", text()},
		{"lowStock", boolean().opt()},
		{"orderNow", boolean().def(false)},
		{"includeArchived", boolean().def(false)},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Q               *string `json:"q"`
		Asset           string  `json:"asset"`
		LowStock        *bool   `json:"lowStock"`
		OrderNow        bool    `json:"orderNow"`
		IncludeArchived bool    `json:"includeArchived"`
		Limit           int64   `json:"limit"`
		Cursor          *string `json:"cursor"`
	}) (result, error) {
		if in.OrderNow {
			list, err := get(s, contract.OpPartsOrderNow, nil)
			if err != nil {
				return result{}, err
			}
			return result{
				summary: plural(len(list.Items), "part") + " to order now.",
				data: row{{"orderNow", rows(list.Items, func(i contract.OrderNowItem) row {
					return row{{"part", i.PartName}, {"partId", i.PartID}, {"task", i.TaskTitle}, {"quantity", i.Quantity}, {"inStock", i.StockCount},
						{"neededBy", i.NeededBy}, {"orderBy", i.OrderBy}, {"late", flag(i.Late)}, {"supplier", i.Supplier}, {"shopUrl", i.ShopURL}}
				})}},
			}, nil
		}
		q := query{"q": in.Q, "lowStock": in.LowStock, "cursor": in.Cursor, "limit": in.Limit}
		if in.Asset != "" {
			id, err := s.assetID(in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"] = id
		}
		if in.IncludeArchived {
			q["includeArchived"] = "true"
		}
		page, err := get(s, contract.OpPartsList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "part") + "." + moreHint(page.NextCursor),
			data:    row{{"parts", rows(page.Items, partRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var adjustStock = &tool{
	name:        "adjust_stock",
	title:       "Adjust the stock of a part",
	description: "Books a stock movement for a spare part and returns the new stock. delta is the change: negative when parts were used up, positive when bought (a purchase also ends a pending order). reason defaults to `used` for a negative and `bought` for a positive delta; use `correction` after counting. Stock never goes below zero. Completing a task that has the part linked already books its usage, do not book it twice.",
	mode:        creating,
	input: fields{
		{"part", partRef()},
		{"delta", safeInt().min(-100_000).max(100_000).desc("Change in pieces: -2 = two used, +10 = ten bought")},
		{"reason", enum(contract.PartMovementReasons...).opt()},
		{"note", str().trim().opt()},
	},
	run: handle(func(s *session, in struct {
		Part   string  `json:"part"`
		Delta  int64   `json:"delta"`
		Reason *string `json:"reason"`
		Note   *string `json:"note"`
	}) (result, error) {
		if in.Delta == 0 {
			return result{}, invalid("delta must not be zero.")
		}
		part, err := s.resolvePart(in.Part)
		if err != nil {
			return result{}, err
		}
		reason := "bought"
		if in.Delta < 0 {
			reason = "used"
		}
		b := body{"delta": in.Delta, "reason": or(in.Reason, reason)}
		updated, err := send(s, contract.OpPartsStock, b.set("note", in.Note), part.ID)
		if err != nil {
			return result{}, err
		}
		low := ""
		if updated.LowStock {
			low = " (below minimum)"
		}
		return result{
			summary: fmt.Sprintf("%s: stock %d -> %d%s.", updated.Name, part.StockCount, updated.StockCount, low),
			data:    partRow(updated),
		}, nil
	}),
}

var savePart = &tool{
	name:        "save_part",
	title:       "Create or change a spare part",
	description: "Without part creates a spare part (name required; stock is the starting stock); with part (id, name or part number) changes only the fields passed, null clears one. unitPriceMinor is in minor units. orderedQty marks that many as ordered (0 clears the order; booking the purchase with adjust_stock clears it too). archived hides the part. Stock itself changes with adjust_stock.",
	mode:        creating,
	input: fields{
		{"part", text()},
		{"name", text()},
		{"partNumber", clearable()},
		{"supplier", clearable()},
		{"shopUrl", text()},
		{"unitPriceMinor", integer().orNull().opt()},
		{"stock", optCount()},
		{"minStock", optCount()},
		{"reorderQty", optCount()},
		{"leadTimeDays", optCount()},
		{"notes", clearable().desc("Markdown")},
		{"orderedQty", optCount()},
		{"archived", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Part           string             `json:"part,omitzero"`
		Name           *string            `json:"name,omitzero"`
		PartNumber     schema.Opt[string] `json:"partNumber,omitzero"`
		Supplier       schema.Opt[string] `json:"supplier,omitzero"`
		ShopURL        *string            `json:"shopUrl,omitzero"`
		UnitPriceMinor schema.Opt[int64]  `json:"unitPriceMinor,omitzero"`
		Stock          *int64             `json:"stock,omitzero"`
		MinStock       *int64             `json:"minStock,omitzero"`
		ReorderQty     *int64             `json:"reorderQty,omitzero"`
		LeadTimeDays   *int64             `json:"leadTimeDays,omitzero"`
		Notes          schema.Opt[string] `json:"notes,omitzero"`
		OrderedQty     *int64             `json:"orderedQty,omitzero"`
		Archived       *bool              `json:"archived,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "part", "stock", "orderedQty")
		if err != nil {
			return result{}, err
		}
		var saved contract.Part
		verb := "Created"
		if in.Part != "" {
			verb = "Saved"
			if in.Stock != nil {
				return result{}, invalid("stock is the starting stock of a new part; change it with adjust_stock.")
			}
			part, err := s.resolvePart(in.Part)
			if err != nil {
				return result{}, err
			}
			saved = part
			if in.OrderedQty == nil {
				if _, err := changes(b); err != nil {
					return result{}, err
				}
			}
			if len(b) > 0 {
				if saved, err = send(s, contract.OpPartsUpdate, b, part.ID); err != nil {
					return result{}, err
				}
			}
		} else {
			if _, err := need(in.Name, "name", "a part"); err != nil {
				return result{}, err
			}
			delete(b, "archived")
			if saved, err = send(s, contract.OpPartsCreate, b.set("stockCount", in.Stock)); err != nil {
				return result{}, err
			}
		}
		if in.OrderedQty != nil {
			if saved, err = send(s, contract.OpPartsOrdered, body{"qty": *in.OrderedQty}, saved.ID); err != nil {
				return result{}, err
			}
		}
		ordered := ""
		if saved.OrderedQty != 0 {
			ordered = fmt.Sprintf("; %d on order", saved.OrderedQty)
		}
		return result{summary: verb + " the part " + saved.Name + ordered + ".", data: partRow(saved)}, nil
	}),
}

var linkPart = &tool{
	name:        "link_part",
	title:       "Link a spare part to an asset or task",
	description: "Says that a part (id, name or part number) belongs to an asset (id or name) or is used by a task (id or title): give one of asset and task. For a task, qty (default 1) is taken out of stock on every completion; calling again changes it. remove: true takes the link away. get_asset and get_task list the linked parts.",
	mode:        updating,
	input: fields{
		{"part", str()},
		{"asset", text()},
		{"task", text()},
		{"qty", optCount()},
		{"remove", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Part   string  `json:"part"`
		Asset  *string `json:"asset"`
		Task   *string `json:"task"`
		Qty    *int64  `json:"qty"`
		Remove bool    `json:"remove"`
	}) (result, error) {
		if (in.Asset == nil) == (in.Task == nil) {
			return result{}, invalid("Give one of asset and task.")
		}
		part, err := s.resolvePart(in.Part)
		if err != nil {
			return result{}, err
		}
		var owner string
		if in.Task != nil {
			task, err := s.resolveTask(*in.Task)
			if err != nil {
				return result{}, err
			}
			owner = task.Title
			linked, err := get(s, contract.OpTaskPartsList, query{"limit": 200}, task.ID)
			if err != nil {
				return result{}, err
			}
			i := slices.IndexFunc(linked.Items, func(l contract.TaskPart) bool { return l.PartID == part.ID })
			switch {
			case in.Remove:
				if i >= 0 {
					_, err = get(s, contract.OpTaskPartsUnlink, nil, task.ID, part.ID)
				}
			case i < 0:
				_, err = send(s, contract.OpTaskPartsLink, body{"partId": part.ID}.set("qty", in.Qty), task.ID)
			case in.Qty != nil && *in.Qty != linked.Items[i].Qty:
				_, err = send(s, contract.OpTaskPartsUpdate, body{"qty": *in.Qty}, task.ID, part.ID)
			}
			if err != nil {
				return result{}, err
			}
		} else {
			asset, err := s.resolveAsset(*in.Asset)
			if err != nil {
				return result{}, err
			}
			owner = asset.Name
			linked, err := get(s, contract.OpAssetPartsList, query{"limit": 200}, asset.ID)
			if err != nil {
				return result{}, err
			}
			has := slices.ContainsFunc(linked.Items, func(l contract.AssetPart) bool { return l.PartID == part.ID })
			switch {
			case in.Remove && has:
				_, err = get(s, contract.OpAssetPartsUnlink, nil, asset.ID, part.ID)
			case !in.Remove && !has:
				_, err = send(s, contract.OpAssetPartsLink, body{"partId": part.ID}, asset.ID)
			}
			if err != nil {
				return result{}, err
			}
		}
		verb := " is linked to "
		if in.Remove {
			verb = " is no longer linked to "
		}
		return result{summary: part.Name + verb + owner + ".", data: row{{"partId", part.ID}}}, nil
	}),
}
