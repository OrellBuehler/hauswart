package mcp

import (
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func vehicleRef() kind {
	return str().desc("Vehicle: its id, its name or its plate (spaces do not matter)")
}

func vehicleLabel(v contract.Asset) string {
	if v.Vehicle != nil && v.Vehicle.Plate != nil && *v.Vehicle.Plate != "" {
		return v.Name + ", " + *v.Vehicle.Plate
	}
	return v.Name
}

func notAVehicle(a contract.Asset) error {
	return invalid("\"%s\" is a %s, not a vehicle.", a.Name, a.Kind)
}

// resolveVehicle is a vehicle by id, exact name or plate; a part of a name or plate works when it is unambiguous.
func (s *session) resolveVehicle(ref string) (contract.Asset, error) {
	var none contract.Asset
	search, err := searchText("give the vehicle's id, name or plate", ref)
	if err != nil {
		return none, err
	}
	if schema.Len(search.text) <= 64 {
		asset, err := get(s, contract.OpAssetsGet, nil, search.text)
		switch {
		case err == nil && asset.Kind == "vehicle":
			return asset, nil
		case err == nil:
			return none, notAVehicle(asset)
		case !isNotFound(err):
			return none, err
		}
	}
	active, err := all(s, contract.OpAssetsList, query{"kind": "vehicle", "limit": 200})
	if err != nil {
		return none, err
	}
	wanted, plate := strings.ToLower(search.text), plateKey(search.text)
	matching := func(vehicles []contract.Asset) []contract.Asset {
		plateOf := func(v contract.Asset) string {
			if v.Vehicle == nil || v.Vehicle.Plate == nil {
				return ""
			}
			return plateKey(*v.Vehicle.Plate)
		}
		var exact, loose []contract.Asset
		for _, v := range vehicles {
			if strings.ToLower(schema.Trim(v.Name)) == wanted || plate != "" && plateOf(v) == plate {
				exact = append(exact, v)
			}
			if strings.Contains(strings.ToLower(v.Name), wanted) || plate != "" && strings.Contains(plateOf(v), plate) {
				loose = append(loose, v)
			}
		}
		if len(exact) > 0 {
			return exact
		}
		return loose
	}
	vehicles, hits := active, matching(active)
	// An archived vehicle keeps its accessories and its history: it is found by name once no active one answers.
	if len(hits) == 0 {
		if vehicles, err = all(s, contract.OpAssetsList, query{"kind": "vehicle", "limit": 200, "includeArchived": "true"}); err != nil {
			return none, err
		}
		if hits = matching(vehicles); len(hits) == 0 {
			vehicles = active
		}
	}
	return match("Vehicle", ref, hits, func(contract.Asset) bool { return true },
		func(v contract.Asset) string { return vehicleLabel(v) + " (" + v.ID + ")" },
		func() error {
			page, err := get(s, contract.OpAssetsList, query{"q": search.q, "limit": 10})
			if err != nil {
				return err
			}
			if i := slices.IndexFunc(page.Items, func(a contract.Asset) bool { return strings.ToLower(schema.Trim(a.Name)) == wanted }); i >= 0 {
				return notAVehicle(page.Items[i])
			}
			known := make([]string, len(vehicles))
			for i, v := range vehicles {
				known[i] = vehicleLabel(v)
			}
			return notFound("No vehicle matches \"%s\". Known vehicles: %s.", ref, orNone(strings.Join(known, "; ")))
		})
}

func odometerText(o *contract.OdometerSummary) string {
	if o == nil {
		return "no odometer reading yet"
	}
	return schema.Number(o.Value) + " " + o.Unit + " on " + o.Date
}

// accessoryRow is enough to recognise an accessory and know its warranty; get_asset has the rest.
func accessoryRow(a contract.Asset) row {
	return row{{"id", a.ID}, {"name", a.Name}, {"kind", a.Kind}, {"manufacturer", a.Manufacturer}, {"model", a.Model},
		{"purchaseDate", a.PurchaseDate}, {"warrantyUntil", a.WarrantyUntil}, {"warrantyExtendedUntil", a.WarrantyExtendedUntil}}
}

func needsAttention(t contract.Task) bool {
	return t.State != nil && (t.State.Status == "overdue" || t.State.Status == "due" || t.State.Status == "open")
}

var getVehicle = &tool{
	name:        "get_vehicle",
	title:       "Get a vehicle",
	description: "A vehicle (an asset of kind vehicle) with its details - plate, VIN, registration number, first registration, fuel, tire sizes, where it is kept - the latest odometer reading and its date, its open tasks with their due state (service, tire change, inspection, ...), its accessories (roof box, child seat, ...: ordinary assets linked to it, with manufacturer, model, purchase date and warranty; read one in full with get_asset) and, when the household uploaded one for the Garage, its 3D model (model3d: file name and size; the file itself is not offered). The vehicle is given by id, name or plate.",
	mode:        reading,
	input:       fields{{"vehicle", vehicleRef()}},
	run: handle(func(s *session, in struct {
		Vehicle string `json:"vehicle"`
	}) (result, error) {
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		details, err := get(s, contract.OpVehiclesGet, nil, asset.ID)
		if err != nil {
			return result{}, err
		}
		tasks, err := get(s, contract.OpTasksList, query{"assetId": asset.ID, "limit": 100})
		if err != nil {
			return result{}, err
		}
		accessories, err := get(s, contract.OpAssetsList, query{"parentAssetId": asset.ID, "limit": 100})
		if err != nil {
			return result{}, err
		}
		users, err := s.users()
		if err != nil {
			return result{}, err
		}
		more := accessories.NextCursor != nil && *accessories.NextCursor != ""
		summary := vehicleLabel(asset) + ": " + odometerText(details.Odometer) + "; " + plural(len(tasks.Items), "open task")
		attention := 0
		for _, t := range tasks.Items {
			if needsAttention(t) {
				attention++
			}
		}
		if attention > 0 {
			summary += ", " + strconv.Itoa(attention) + " need attention"
		}
		summary += "; " + plural(len(accessories.Items), "accessory", "accessories")
		if more {
			summary += " or more"
		}
		var model any
		if m := details.Model.V; m != nil {
			model = row{{"filename", m.Filename}, {"size", m.Size}}
		}
		names := userNames(users)
		return result{summary: summary + ".", data: row{
			{"id", asset.ID},
			{"name", asset.Name},
			{"manufacturer", asset.Manufacturer},
			{"model", asset.Model},
			{"plate", details.Plate},
			{"vin", details.VIN},
			{"registrationNumber", details.RegistrationNumber},
			{"firstRegistration", details.FirstRegistration},
			{"fuel", details.FuelType},
			{"tireSizeSummer", details.TireSizeSummer},
			{"tireSizeWinter", details.TireSizeWinter},
			{"location", details.Location},
			{"notes", details.Notes},
			{"odometerUnit", details.OdometerUnit},
			{"odometer", details.Odometer},
			{"model3d", model},
			{"archived", flag(asset.ArchivedAt != nil)},
			{"tasks", rows(tasks.Items, func(t contract.Task) row { return taskRow(t, names) })},
			{"tasksTruncated", flag(tasks.NextCursor != nil && *tasks.NextCursor != "")},
			{"accessories", rows(accessories.Items, accessoryRow)},
			{"accessoriesTruncated", flag(more)},
		}}, nil
	}),
}

var recordOdometer = &tool{
	name:        "record_odometer",
	title:       "Record an odometer reading",
	description: "Records the odometer of a vehicle (id, name or plate) in its own unit (km or mi): value is what the display shows, date defaults to today and cannot be in the future. A value lower than the reading before it is refused as a typo; pass force: true only when the instrument cluster was replaced. Tasks that count on the odometer (a service every 15000 km) move at once; the result lists the vehicle's tasks that need attention.",
	mode:        creating,
	input: fields{
		{"vehicle", vehicleRef()},
		{"value", num().min(0).max(10_000_000)},
		{"date", date().opt()},
		{"note", str().trim().opt()},
		{"force", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Vehicle string  `json:"vehicle"`
		Value   float64 `json:"value"`
		Date    *string `json:"date"`
		Note    *string `json:"note"`
		Force   *bool   `json:"force"`
	}) (result, error) {
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		reading, err := send(s, contract.OpOdometerCreate, body{"value": in.Value}.set("date", in.Date).set("note", in.Note).set("force", in.Force), asset.ID)
		if err != nil {
			return result{}, err
		}
		details, err := get(s, contract.OpVehiclesGet, nil, asset.ID)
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
		names := userNames(users)
		attention := []row{}
		for _, t := range tasks.Items {
			if needsAttention(t) {
				attention = append(attention, taskRow(t, names))
			}
		}
		unit := details.OdometerUnit
		return result{
			summary: "Recorded " + schema.Number(reading.Value) + " " + unit + " for " + vehicleLabel(asset) + " on " + reading.Date + ".",
			data: row{{"id", reading.ID}, {"vehicle", asset.Name}, {"vehicleId", asset.ID}, {"date", reading.Date}, {"value", reading.Value},
				{"unit", unit}, {"note", reading.Note}, {"current", details.Odometer}, {"tasksNeedingAttention", attention}},
		}, nil
	}),
}

func vehicleText(max float64) kind { return str().trim().max(max).orNull() }

var setVehicleDetails = &tool{
	name:        "set_vehicle_details",
	title:       "Set a vehicle's details",
	description: "Changes the registration details of a vehicle (id, name or plate): plate, VIN, registrationNumber (the number of the registration document, in Switzerland the Stammnummer), firstRegistration (YYYY-MM-DD), fuel, the tire sizes for summer and winter ('205/55 R16 91V'), location (where it is kept), odometerUnit and notes. Only the fields you pass change, and null clears one. odometerUnit (km or mi) relabels the readings, it does not convert them. Name, manufacturer, model and purchase date belong to the asset: update_asset.",
	mode:        updating,
	input: fields{
		{"vehicle", vehicleRef()},
		{"plate", vehicleText(32).opt()},
		{"vin", vehicleText(32).opt()},
		{"registrationNumber", vehicleText(32).opt()},
		{"firstRegistration", date().orNull().opt()},
		{"fuel", enum(contract.VehicleFuelTypes...).orNull().opt()},
		{"tireSizeSummer", vehicleText(64).opt()},
		{"tireSizeWinter", vehicleText(64).opt()},
		{"location", vehicleText(200).opt()},
		{"odometerUnit", enum("km", "mi").opt()},
		{"notes", vehicleText(20_000).opt().desc("Markdown")},
	},
	run: handle(func(s *session, in struct {
		Vehicle            string             `json:"vehicle,omitzero"`
		Plate              schema.Opt[string] `json:"plate,omitzero"`
		VIN                schema.Opt[string] `json:"vin,omitzero"`
		RegistrationNumber schema.Opt[string] `json:"registrationNumber,omitzero"`
		FirstRegistration  schema.Opt[string] `json:"firstRegistration,omitzero"`
		Fuel               schema.Opt[string] `json:"fuel,omitzero"`
		TireSizeSummer     schema.Opt[string] `json:"tireSizeSummer,omitzero"`
		TireSizeWinter     schema.Opt[string] `json:"tireSizeWinter,omitzero"`
		Location           schema.Opt[string] `json:"location,omitzero"`
		OdometerUnit       *string            `json:"odometerUnit,omitzero"`
		Notes              schema.Opt[string] `json:"notes,omitzero"`
	}) (result, error) {
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		changed, err := bodyOf(in, "vehicle", "fuel")
		if err != nil {
			return result{}, err
		}
		changed.set("fuelType", in.Fuel)
		if _, err := changes(changed); err != nil {
			return result{}, err
		}
		current, err := get(s, contract.OpVehiclesGet, nil, asset.ID)
		if err != nil {
			return result{}, err
		}
		// The whole record is replaced: what is not changed goes back as it is.
		b := body{"plate": current.Plate, "vin": current.VIN, "registrationNumber": current.RegistrationNumber,
			"firstRegistration": current.FirstRegistration, "fuelType": current.FuelType, "tireSizeSummer": current.TireSizeSummer,
			"tireSizeWinter": current.TireSizeWinter, "location": current.Location, "odometerUnit": current.OdometerUnit,
			"notes": current.Notes, "costBookId": current.CostBookID}
		for name, v := range changed {
			b[name] = v
		}
		saved, err := send(s, contract.OpVehiclesPut, b, asset.ID)
		if err != nil {
			return result{}, err
		}
		label := asset.Name
		if saved.Plate != nil && *saved.Plate != "" {
			label += ", " + *saved.Plate
		}
		return result{summary: "Saved the details of " + label + ".", data: row{
			{"id", asset.ID}, {"name", asset.Name}, {"plate", saved.Plate}, {"vin", saved.VIN},
			{"registrationNumber", saved.RegistrationNumber}, {"firstRegistration", saved.FirstRegistration}, {"fuel", saved.FuelType},
			{"tireSizeSummer", saved.TireSizeSummer}, {"tireSizeWinter", saved.TireSizeWinter}, {"location", saved.Location},
			{"notes", saved.Notes}, {"odometerUnit", saved.OdometerUnit},
		}}, nil
	}),
}

var listOdometerReadings = &tool{
	name:        "list_odometer_readings",
	title:       "List a vehicle's odometer readings",
	description: "Every odometer reading of a vehicle (id, name or plate), newest first, with its source: manual (typed in, record_odometer) or the completion, service log entry, fill or tire change that wrote it.",
	mode:        reading,
	input:       slices.Concat(fields{{"vehicle", vehicleRef()}}, paging()),
	run: handle(func(s *session, in struct {
		Vehicle string  `json:"vehicle"`
		Limit   *int64  `json:"limit"`
		Cursor  *string `json:"cursor"`
	}) (result, error) {
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		page, err := get(s, contract.OpOdometerList, query{"limit": in.Limit, "cursor": in.Cursor}, asset.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "reading") + " of " + vehicleLabel(asset) + "." + moreHint(page.NextCursor),
			data: row{
				{"vehicleId", asset.ID},
				{"readings", rows(page.Items, func(r contract.OdometerReading) row {
					return row{{"id", r.ID}, {"date", r.Date}, {"value", r.Value}, {"source", r.Source}, {"note", r.Note}}
				})},
				{"nextCursor", page.NextCursor},
			},
		}, nil
	}),
}

var removeOdometerReading = &tool{
	name:        "remove_odometer_reading",
	title:       "Remove a wrong odometer reading",
	description: "Removes a manual odometer reading (id from list_odometer_readings), to correct a typo: record the right value with record_odometer afterwards. A reading written by a completion, service log entry, fill or tire change is refused; correct that record instead.",
	mode:        undoing,
	input:       fields{{"id", str()}},
	run: handle(func(s *session, in struct {
		ID string `json:"id"`
	}) (result, error) {
		if _, err := get(s, contract.OpOdometerDelete, nil, in.ID); err != nil {
			return result{}, err
		}
		return result{summary: "Removed the reading.", data: row{{"id", in.ID}}}, nil
	}),
}
