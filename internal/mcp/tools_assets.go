package mcp

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func assetRef() kind { return str().desc("Asset id, name or (vehicles) plate, from list_assets") }

// The fields of an asset, as they are written; a change may also clear most of them.
func assetKind() kind {
	return enum(contract.AssetKinds...).desc("device, plant, fixture, vehicle or other")
}
func assetRoom() kind     { return str().desc("Room id, slug or name") }
func assetCategory() kind { return str().desc("Free text, e.g. a type of appliance") }
func assetNotes() kind    { return str().desc("Markdown notes") }
func showOnEmergency() kind {
	return boolean().desc("Show on the emergency page")
}

func assetVehicle() kind {
	return vehicleRef().desc("The vehicle the asset belongs to, as an accessory (a roof box, a child seat): its id, name or plate. Not for vehicles themselves")
}

// assetValues are the fields from category on, in the order they are listed.
func assetValues() fields {
	return fields{
		{"category", assetCategory()},
		{"manufacturer", str()},
		{"model", str()},
		{"serialNumber", str()},
		{"barcode", str()},
		{"purchaseDate", date()},
		{"installedDate", date()},
		{"expectedLifeYears", safeInt().min(1).max(contract.MaxLifeYears)},
		{"replacementCost", str().desc("Of a new one, for get_cost_forecast")},
		{"warrantyUntil", date()},
		{"warrantyExtendedUntil", date()},
		{"notes", assetNotes()},
		{"species", str().desc("Plants: species")},
		{"light", str().desc("Plants: light needs")},
		{"waterNotes", str().desc("Plants: watering notes")},
	}
}

func each(f fields, change func(kind) kind) fields {
	for i := range f {
		f[i].kind = change(f[i].kind)
	}
	return f
}

type assetInput struct {
	Name                  *string            `json:"name,omitzero"`
	Kind                  *string            `json:"kind,omitzero"`
	Room                  schema.Opt[string] `json:"room,omitzero"`
	Vehicle               schema.Opt[string] `json:"vehicle,omitzero"`
	Category              schema.Opt[string] `json:"category,omitzero"`
	Manufacturer          schema.Opt[string] `json:"manufacturer,omitzero"`
	Model                 schema.Opt[string] `json:"model,omitzero"`
	SerialNumber          schema.Opt[string] `json:"serialNumber,omitzero"`
	Barcode               schema.Opt[string] `json:"barcode,omitzero"`
	PurchaseDate          schema.Opt[string] `json:"purchaseDate,omitzero"`
	InstalledDate         schema.Opt[string] `json:"installedDate,omitzero"`
	ExpectedLifeYears     schema.Opt[int64]  `json:"expectedLifeYears,omitzero"`
	ReplacementCost       schema.Opt[string] `json:"replacementCost,omitzero"`
	WarrantyUntil         schema.Opt[string] `json:"warrantyUntil,omitzero"`
	WarrantyExtendedUntil schema.Opt[string] `json:"warrantyExtendedUntil,omitzero"`
	Notes                 schema.Opt[string] `json:"notes,omitzero"`
	Species               schema.Opt[string] `json:"species,omitzero"`
	Light                 schema.Opt[string] `json:"light,omitzero"`
	WaterNotes            schema.Opt[string] `json:"waterNotes,omitzero"`
	ShowOnEmergency       *bool              `json:"showOnEmergency,omitzero"`
	Archived              *bool              `json:"archived,omitzero"`
}

// body is the fields as the API takes them: room and vehicle resolved to their ids, null to clear them.
func (in assetInput) body(s *session) (body, error) {
	b, err := bodyOf(in, "asset", "room", "vehicle", "replacementCost")
	if err != nil {
		return nil, err
	}
	if err := s.price(b, "replacementCost", in.ReplacementCost); err != nil {
		return nil, err
	}
	room, err := idOfNamed(in.Room, s.roomID)
	if err != nil {
		return nil, err
	}
	vehicle, err := idOfNamed(in.Vehicle, s.vehicleID)
	if err != nil {
		return nil, err
	}
	return b.set("roomId", room).set("parentAssetId", vehicle), nil
}

// idOfNamed is idOf for a reference that says nothing when it is empty.
func idOfNamed(ref schema.Opt[string], resolve func(string) (string, error)) (schema.Opt[string], error) {
	if ref.V != nil && *ref.V == "" {
		return schema.Opt[string]{}, nil
	}
	return idOf(ref, resolve)
}

func assetDetail(a contract.Asset) row {
	return assetRow(a).with(
		entry{"slug", a.Slug},
		entry{"serialNumber", a.SerialNumber},
		entry{"barcode", a.Barcode},
		entry{"purchaseDate", a.PurchaseDate},
		entry{"installedDate", a.InstalledDate},
		entry{"expectedLifeYears", a.ExpectedLifeYears.V},
		entry{"usualLifeYears", a.UsualLifeYears.V},
		entry{"replacementCost", priceText(a.ReplacementCostMinor, a.ReplacementCostCurrency)},
		entry{"showOnEmergency", flag(a.ShowOnEmergency)},
		entry{"notes", a.Notes},
		entry{"species", a.Species},
		entry{"light", a.Light},
		entry{"waterNotes", a.WaterNotes},
	)
}

var listRooms = &tool{
	name:        "list_rooms",
	title:       "List rooms",
	description: "All rooms of the household, in display order, with ids. Room names can be used wherever a tool takes a room.",
	mode:        reading,
	run: handle(func(s *session, _ struct{}) (result, error) {
		list, err := s.rooms()
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(list), "room") + ".",
			data: row{{"rooms", rows(list, func(r contract.Room) row {
				return row{{"id", r.ID}, {"name", r.Name}, {"slug", r.Slug}, {"notes", r.Notes}}
			})}},
		}, nil
	}),
}

var saveRoom = &tool{
	name:        "save_room",
	title:       "Create or rename a room",
	description: "Without room creates a room (name required); with room (id, slug or name) changes only the fields passed: name, notes (null clears) and sortOrder (its place in the list).",
	mode:        creating,
	input: fields{
		{"room", text()},
		{"name", text()},
		{"notes", clearable().desc("Markdown")},
		{"sortOrder", integer().opt()},
	},
	run: handle(func(s *session, in struct {
		Room      string             `json:"room"`
		Name      *string            `json:"name"`
		Notes     schema.Opt[string] `json:"notes"`
		SortOrder *int64             `json:"sortOrder"`
	}) (result, error) {
		b := body{}.set("name", in.Name).set("notes", in.Notes).set("sortOrder", in.SortOrder)
		var saved contract.Room
		verb := "Created"
		if in.Room != "" {
			verb = "Saved"
			if _, err := changes(b); err != nil {
				return result{}, err
			}
			room, err := s.resolveRoom(in.Room)
			if err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpRoomsUpdate, b, room.ID); err != nil {
				return result{}, err
			}
		} else {
			name, err := need(in.Name, "name", "a room")
			if err != nil {
				return result{}, err
			}
			b["name"] = name
			if saved, err = send(s, contract.OpRoomsCreate, b); err != nil {
				return result{}, err
			}
		}
		return result{
			summary: verb + " the room " + saved.Name + ".",
			data:    row{{"id", saved.ID}, {"name", saved.Name}, {"slug", saved.Slug}, {"notes", saved.Notes}},
		}, nil
	}),
}

var listAssets = &tool{
	name:        "list_assets",
	title:       "List assets",
	description: "Devices, plants, fixtures, vehicles and other things in the household. Filter by kind, room (id, slug or name), vehicle (the accessories of that vehicle: id, name or plate) and q (text in name, model, manufacturer, serial, barcode). An accessory's row names its vehicle. Archived assets are hidden unless includeArchived.",
	mode:        reading,
	input: fields{
		{"kind", assetKind().opt()},
		{"room", assetRoom().opt()},
		{"vehicle", assetVehicle().opt()},
		{"q", str().trim().opt()},
		{"includeArchived", boolean().def(false)},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Kind            *string `json:"kind"`
		Room            string  `json:"room"`
		Vehicle         string  `json:"vehicle"`
		Q               *string `json:"q"`
		IncludeArchived bool    `json:"includeArchived"`
		Limit           int64   `json:"limit"`
		Cursor          *string `json:"cursor"`
	}) (result, error) {
		q := query{"kind": in.Kind, "q": in.Q, "cursor": in.Cursor, "limit": in.Limit}
		if in.Room != "" {
			room, err := s.resolveRoom(in.Room)
			if err != nil {
				return result{}, err
			}
			q["roomId"] = room.ID
		}
		if in.Vehicle != "" {
			vehicle, err := s.resolveVehicle(in.Vehicle)
			if err != nil {
				return result{}, err
			}
			q["parentAssetId"] = vehicle.ID
		}
		if in.IncludeArchived {
			q["includeArchived"] = "true"
		}
		page, err := get(s, contract.OpAssetsList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "asset") + "." + moreHint(page.NextCursor),
			data:    row{{"assets", rows(page.Items, assetRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var getAsset = &tool{
	name:        "get_asset",
	title:       "Get an asset",
	description: "One asset in full (model, serial number, purchase and warranty dates, notes) together with its tasks and their due state, its linked contacts and its spare parts.",
	mode:        reading,
	input:       fields{{"asset", assetRef()}},
	run: handle(func(s *session, in struct {
		Asset string `json:"asset"`
	}) (result, error) {
		asset, err := s.resolveAsset(in.Asset)
		if err != nil {
			return result{}, err
		}
		tasks, err := get(s, contract.OpTasksList, query{"assetId": asset.ID, "limit": 100})
		if err != nil {
			return result{}, err
		}
		users, err := s.users()
		if err != nil {
			return result{}, err
		}
		contacts, err := get(s, contract.OpAssetContactsList, query{"limit": 50}, asset.ID)
		if err != nil {
			return result{}, err
		}
		parts, err := get(s, contract.OpAssetPartsList, query{"limit": 50}, asset.ID)
		if err != nil {
			return result{}, err
		}
		summary := asset.Name
		if asset.RoomName != nil && *asset.RoomName != "" {
			summary += " (" + *asset.RoomName + ")"
		}
		names := userNames(users)
		return result{
			summary: summary + ": " + plural(len(tasks.Items), "task") + ".",
			data: assetDetail(asset).with(
				entry{"tasks", rows(tasks.Items, func(t contract.Task) row { return taskRow(t, names) })},
				entry{"tasksTruncated", flag(tasks.NextCursor != nil && *tasks.NextCursor != "")},
				entry{"contacts", rows(contacts.Items, func(l contract.AssetContact) row {
					return row{{"id", l.ContactID}, {"name", l.Contact.Name}, {"role", l.Role}, {"phone", l.Contact.Phone}}
				})},
				entry{"parts", rows(parts.Items, func(l contract.AssetPart) row {
					return row{{"id", l.PartID}, {"name", l.Part.Name}, {"stock", l.Part.StockCount}}
				})},
			),
		}, nil
	}),
}

var createAsset = &tool{
	name:        "create_asset",
	title:       "Create an asset",
	description: "Adds a device, plant, fixture, vehicle or other thing. Only name is required; kind defaults to device. Set a vehicle's plate and registration data with set_vehicle_details and record its odometer with record_odometer. A roof box, child seat or other accessory of a vehicle is an ordinary asset that names its vehicle (vehicle = id, name or plate); a vehicle itself belongs to nothing. Dates are YYYY-MM-DD. Add tasks for it with create_task (asset = its name or id).",
	mode:        creating,
	input: slices.Concat(
		fields{{"name", str().trim()}, {"kind", assetKind().opt()}, {"room", assetRoom().opt()}, {"vehicle", assetVehicle().opt()}},
		each(append(assetValues(), field{"showOnEmergency", showOnEmergency()}), kind.opt),
	),
	run: handle(func(s *session, in assetInput) (result, error) {
		b, err := in.body(s)
		if err != nil {
			return result{}, err
		}
		asset, err := send(s, contract.OpAssetsCreate, b)
		if err != nil {
			return result{}, err
		}
		summary := "Created " + asset.Kind + " \"" + asset.Name + "\""
		if asset.RoomName != nil && *asset.RoomName != "" {
			summary += " in " + *asset.RoomName
		}
		if name := asset.ParentAssetName.V; name != nil && *name != "" {
			summary += " for " + *name
		}
		return result{summary: summary + ".", data: assetDetail(asset)}, nil
	}),
}

// assetChanges are the members of a change, in the order the answer names them.
var assetChanges = []string{"name", "kind", "category", "manufacturer", "model", "serialNumber", "barcode", "purchaseDate",
	"installedDate", "expectedLifeYears", "replacementCostMinor", "warrantyUntil", "warrantyExtendedUntil", "notes", "species", "light", "waterNotes", "showOnEmergency",
	"archived", "roomId", "parentAssetId"}

var updateAsset = &tool{
	name:        "update_asset",
	title:       "Update an asset",
	description: "Changes fields of an asset; only the fields you pass change, and null clears one. vehicle (id, name or plate) says which vehicle an accessory belongs to, null unlinks it; a vehicle itself cannot belong to one. archived: true archives the asset (hides it, keeps its history), false restores it.",
	mode:        updating,
	input: slices.Concat(
		fields{{"asset", assetRef()}, {"name", str().trim().opt()}, {"kind", assetKind().opt()}},
		each(slices.Concat(fields{{"room", assetRoom()}, {"vehicle", assetVehicle()}}, assetValues()),
			func(k kind) kind { return k.orNull().opt() }),
		fields{{"showOnEmergency", showOnEmergency().opt()}, {"archived", boolean().opt()}},
	),
	run: handle(func(s *session, in struct {
		assetInput
		Asset string `json:"asset,omitzero"`
	}) (result, error) {
		current, err := s.resolveAsset(in.Asset)
		if err != nil {
			return result{}, err
		}
		b, err := in.body(s)
		if err != nil {
			return result{}, err
		}
		var changed []string
		for _, name := range assetChanges {
			if _, ok := b[name]; ok {
				changed = append(changed, name)
			}
		}
		if len(changed) == 0 {
			return result{}, invalid("Pass at least one field to change.")
		}
		asset, err := send(s, contract.OpAssetsUpdate, b, current.ID)
		if err != nil {
			return result{}, err
		}
		return result{summary: "Updated \"" + asset.Name + "\" (" + strings.Join(changed, ", ") + ").", data: assetDetail(asset)}, nil
	}),
}
