package mcp

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func hintRow(h contract.Hint) row {
	return row{
		{"id", h.ID},
		{"asset", h.AssetName},
		{"assetId", h.AssetID},
		{"kind", h.Kind},
		{"title", h.Title},
		{"text", h.BodyMd},
		{"pinned", flag(h.Pinned)},
		{"task", h.TaskTitle},
		{"comments", count(h.CommentCount)},
	}
}

func logRow(e contract.ServiceLogEntry) row {
	var description any
	if e.DescriptionMd != "" {
		description = e.DescriptionMd
	}
	return row{
		{"id", e.ID},
		{"asset", e.AssetName},
		{"assetId", e.AssetID},
		{"date", e.Date},
		{"kind", e.Kind},
		{"title", e.Title},
		{"description", description},
		{"contact", e.ContactName},
		{"performedBy", e.PerformedBy},
		{"costMinor", e.CostMinor},
		{"currency", e.Currency},
		{"odometer", e.Odometer},
	}
}

func loggedLine(verb string, e contract.ServiceLogEntry) string {
	return verb + " " + e.Kind + " \"" + e.Title + "\" on " + e.AssetName + " (" + e.Date + ")."
}

var listHints = &tool{
	name:        "list_hints",
	title:       "List care hints",
	description: "Care hints attached to assets: tips, rules and warnings such as 'run the dishwasher hot once a month' or 'never use bleach on the worktop'. Filter by asset (id or name) and kind (tip, rule, warning). Pinned hints come first. Read these before advising on how to use or care for a device.",
	mode:        reading,
	input: fields{
		{"asset", text()},
		{"kind", enum(contract.HintKinds...).opt()},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Asset  string  `json:"asset"`
		Kind   *string `json:"kind"`
		Limit  int64   `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		q := query{"kind": in.Kind, "cursor": in.Cursor, "limit": in.Limit}
		of := ""
		if in.Asset != "" {
			asset, err := s.resolveAsset(in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"], of = asset.ID, " for "+asset.Name
		}
		page, err := get(s, contract.OpHintsList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "hint") + of + "." + moreHint(page.NextCursor),
			data:    row{{"hints", rows(page.Items, hintRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var addServiceLog = &tool{
	name:        "add_service_log",
	title:       "Log service work on an asset",
	description: "Adds an entry to an asset's service log: maintenance, repair, installation, inspection, replacement or other. title is required; date defaults to today. contact (id or name from list_contacts) is who did it, performedBy a free-text name, costMinor the cost in minor units of the household currency (cents/Rappen; 12900 = 129.00). resolvedNoteIds are notes of this asset (ids from list_asset_notes) that the work addressed: they become resolved. For work done as part of a recurring task prefer complete_task, which can log it too.",
	mode:        creating,
	input: fields{
		{"asset", str().desc("Asset id, name or (vehicles) plate")},
		{"title", str().trim()},
		{"kind", enum(contract.ServiceLogKinds...).def("maintenance")},
		{"date", date().opt()},
		{"descriptionMd", markdown()},
		{"contact", text()},
		{"performedBy", str().trim().opt()},
		{"costMinor", safeInt().min(0).opt()},
		{"resolvedNoteIds", array(str()).max(50).opt().desc("Ids of the asset's open notes this work addressed")},
	},
	run: handle(func(s *session, in struct {
		Asset           string   `json:"asset,omitzero"`
		Title           *string  `json:"title,omitzero"`
		Kind            *string  `json:"kind,omitzero"`
		Date            *string  `json:"date,omitzero"`
		DescriptionMd   *string  `json:"descriptionMd,omitzero"`
		Contact         string   `json:"contact,omitzero"`
		PerformedBy     *string  `json:"performedBy,omitzero"`
		CostMinor       *int64   `json:"costMinor,omitzero"`
		ResolvedNoteIDs []string `json:"resolvedNoteIds,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "asset", "contact")
		if err != nil {
			return result{}, err
		}
		asset, err := s.resolveAsset(in.Asset)
		if err != nil {
			return result{}, err
		}
		if in.Contact != "" {
			if b["contactId"], err = s.contactID(in.Contact); err != nil {
				return result{}, err
			}
		}
		logged, err := send(s, contract.OpAssetServiceLogCreate, b, asset.ID)
		if err != nil {
			return result{}, err
		}
		return result{summary: loggedLine("Logged", logged), data: logRow(logged)}, nil
	}),
}

var listWarranties = &tool{
	name:        "list_warranties",
	title:       "List warranties",
	description: "Warranty status of the household's assets, soonest to expire first: valid, expiring (within 90 days) or expired, with the last day of cover and the days left. The later of warranty and extended warranty counts. Filter by status. Use it before paying for a repair of something that may still be covered.",
	mode:        reading,
	input: fields{
		{"status", enum(contract.WarrantyStatuses...).opt()},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Status *string `json:"status"`
		Limit  int64   `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		page, err := get(s, contract.OpWarrantiesList, query{"status": in.Status, "limit": in.Limit, "cursor": in.Cursor})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "warranty", "warranties") + "." + moreHint(page.NextCursor),
			data: row{
				{"warranties", rows(page.Items, func(w contract.Warranty) row {
					return row{
						{"assetId", w.AssetID}, {"asset", w.AssetName}, {"room", w.RoomName}, {"manufacturer", w.Manufacturer},
						{"model", w.Model}, {"purchaseDate", w.PurchaseDate}, {"warrantyUntil", w.WarrantyUntil},
						{"extendedUntil", w.WarrantyExtendedUntil}, {"effectiveUntil", w.EffectiveUntil}, {"status", w.Status},
						{"daysLeft", w.DaysLeft},
					}
				})},
				{"nextCursor", page.NextCursor},
			},
		}, nil
	}),
}

var listServiceLog = &tool{
	name:        "list_service_log",
	title:       "List service log entries",
	description: "What was done to the household's assets (add_service_log, completed tasks that logged work), newest first. Filter by asset (id or name), kind and from/to.",
	mode:        reading,
	input: append(fields{
		{"asset", text()},
		{"kind", enum(contract.ServiceLogKinds...).opt()},
		{"from", date().opt()},
		{"to", date().opt()},
	}, paging()...),
	run: handle(func(s *session, in struct {
		Asset  *string `json:"asset"`
		Kind   *string `json:"kind"`
		From   *string `json:"from"`
		To     *string `json:"to"`
		Limit  *int64  `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		q := query{"kind": in.Kind, "from": in.From, "to": in.To, "limit": in.Limit, "cursor": in.Cursor}
		if in.Asset != nil {
			id, err := s.assetID(*in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"] = id
		}
		page, err := get(s, contract.OpServiceLogList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "service log entry", "service log entries") + "." + moreHint(page.NextCursor),
			data:    row{{"entries", rows(page.Items, logRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var updateServiceLog = &tool{
	name:        "update_service_log",
	title:       "Correct a service log entry",
	description: "Corrects a service log entry (id and assetId from list_service_log); only the fields passed change, as in add_service_log; null clears contact, performedBy, costMinor or odometer. odometer (vehicles) is what the display showed.",
	mode:        updating,
	input: fields{
		{"assetId", str()},
		{"id", str()},
		{"title", text()},
		{"kind", enum(contract.ServiceLogKinds...).opt()},
		{"date", date().opt()},
		{"descriptionMd", markdown()},
		{"contact", clearable()},
		{"performedBy", clearable()},
		{"costMinor", integer().orNull().opt()},
		{"odometer", num().orNull().opt()},
		{"resolvedNoteIds", array(str()).opt()},
	},
	run: handle(func(s *session, in struct {
		AssetID         string              `json:"assetId,omitzero"`
		ID              string              `json:"id,omitzero"`
		Title           *string             `json:"title,omitzero"`
		Kind            *string             `json:"kind,omitzero"`
		Date            *string             `json:"date,omitzero"`
		DescriptionMd   *string             `json:"descriptionMd,omitzero"`
		Contact         schema.Opt[string]  `json:"contact,omitzero"`
		PerformedBy     schema.Opt[string]  `json:"performedBy,omitzero"`
		CostMinor       schema.Opt[int64]   `json:"costMinor,omitzero"`
		Odometer        schema.Opt[float64] `json:"odometer,omitzero"`
		ResolvedNoteIDs []string            `json:"resolvedNoteIds,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "assetId", "id", "contact")
		if err != nil {
			return result{}, err
		}
		contact, err := idOf(in.Contact, s.contactID)
		if err != nil {
			return result{}, err
		}
		if b, err = changes(b.set("contactId", contact)); err != nil {
			return result{}, err
		}
		logged, err := send(s, contract.OpAssetServiceLogUpdate, b, in.AssetID, in.ID)
		if err != nil {
			return result{}, err
		}
		return result{summary: loggedLine("Saved", logged), data: logRow(logged)}, nil
	}),
}

var saveHint = &tool{
	name:        "save_hint",
	title:       "Add or change a care hint",
	description: "Without id adds a care hint to an asset (asset and title required); with id (from list_hints) changes only the fields passed. kind is tip (default), rule or warning; text is markdown; pinned puts it first; task (id or title, null unlinks) is the recurring task that goes with it.",
	mode:        creating,
	input: fields{
		{"id", text()},
		{"asset", text()},
		{"title", text()},
		{"text", text()},
		{"kind", enum(contract.HintKinds...).opt()},
		{"pinned", boolean().opt()},
		{"task", clearable()},
	},
	run: handle(func(s *session, in struct {
		ID     string             `json:"id"`
		Asset  *string            `json:"asset"`
		Title  *string            `json:"title"`
		Text   *string            `json:"text"`
		Kind   *string            `json:"kind"`
		Pinned *bool              `json:"pinned"`
		Task   schema.Opt[string] `json:"task"`
	}) (result, error) {
		task, err := idOf(in.Task, func(ref string) (string, error) {
			t, err := s.resolveTask(ref)
			return t.ID, err
		})
		if err != nil {
			return result{}, err
		}
		b := body{}
		b.set("title", in.Title).set("kind", in.Kind).set("pinned", in.Pinned).set("bodyMd", in.Text).set("taskId", task)
		var saved contract.Hint
		verb := "Added"
		if in.ID != "" {
			verb = "Saved"
			if b, err = changes(b); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpHintsUpdate, b, in.ID); err != nil {
				return result{}, err
			}
		} else {
			ref, err := need(in.Asset, "asset", "a hint")
			if err != nil {
				return result{}, err
			}
			assetID, err := s.assetID(ref)
			if err != nil {
				return result{}, err
			}
			if _, err := need(in.Title, "title", "a hint"); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpAssetHintsCreate, b, assetID); err != nil {
				return result{}, err
			}
		}
		return result{summary: verb + " the " + saved.Kind + " \"" + saved.Title + "\" on " + saved.AssetName + ".", data: hintRow(saved)}, nil
	}),
}
