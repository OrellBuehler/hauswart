package mcp

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

var seasonWords = map[string]string{"summer": "summer", "winter": "winter", "all_season": "all-season"}

// treadLimits are the depths in mm below which a season's tires are worn.
var treadLimits = map[string]float64{"summer": 3, "winter": 4, "all_season": 4}

const maxTreadMm = 20

func present(values ...*string) []string {
	var out []string
	for _, v := range values {
		if v != nil && *v != "" {
			out = append(out, *v)
		}
	}
	return out
}

// tireLabel is `winter tires (Musterreifen Frost 205/55 R16)`.
func tireLabel(set contract.TireSet) string {
	label := seasonWords[set.Season] + " tires"
	if detail := strings.Join(present(set.Brand, set.Model, set.Size), " "); detail != "" {
		label += " (" + detail + ")"
	}
	return label
}

func describeSet(set contract.TireSet) string {
	label := tireLabel(set)
	if dot := or(set.Dot, ""); dot != "" {
		label += ", DOT " + dot
	}
	return label + " (" + set.ID + ")"
}

func activeSets(sets []contract.TireSet) []contract.TireSet {
	return slices.DeleteFunc(slices.Clone(sets), func(s contract.TireSet) bool { return s.RetiredAt != nil })
}

func tireRow(s contract.TireSet) row {
	var distanceUnit any
	if s.Distance != nil {
		distanceUnit = s.OdometerUnit
	}
	return row{
		{"id", s.ID},
		{"season", s.Season},
		{"brand", s.Brand},
		{"model", s.Model},
		{"size", s.Size},
		{"dot", s.Dot},
		{"ageYears", s.AgeYears},
		{"treadMm", s.TreadDepthMm},
		{"treadMeasuredOn", s.TreadMeasuredOn},
		{"treadWarning", flag(s.TreadWarning)},
		{"mounted", flag(s.Mounted)},
		{"mountedOn", s.MountedOn},
		{"distance", s.Distance},
		{"distanceUnit", distanceUnit},
		{"storage", s.StorageLocation},
		{"storageContact", s.StorageContactName},
		{"purchasedOn", s.PurchasedOn},
		{"retired", flag(s.RetiredAt != nil)},
		{"notes", s.Notes},
	}
}

// findTireSets are the sets a reference names: an id, else the active sets whose season, brand, model, size or DOT
// contain every word of it ("winter", "winter michelin", "205/55 r16").
func findTireSets(sets []contract.TireSet, ref string) []contract.TireSet {
	for _, s := range sets {
		if s.ID == strings.TrimSpace(ref) {
			return []contract.TireSet{s}
		}
	}
	// Words that say what the thing is, not which one.
	words := slices.DeleteFunc(strings.Fields(strings.ToLower(ref)), func(w string) bool {
		return slices.Contains([]string{"tire", "tires", "tyre", "tyres", "set"}, w)
	})
	if len(words) == 0 {
		return nil
	}
	return slices.DeleteFunc(activeSets(sets), func(s contract.TireSet) bool {
		word := seasonWords[s.Season]
		haystack := strings.ToLower(strings.Join(present(&word, &s.Season, s.Brand, s.Model, s.Size, s.Dot), " "))
		return slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(haystack, w) })
	})
}

func (s *session) tireSetsOf(vehicleID string) ([]contract.TireSet, error) {
	return all(s, contract.OpTireSetsList, query{"includeRetired": true, "limit": 200}, vehicleID)
}

func pickTireSet(sets []contract.TireSet, vehicle contract.Asset, ref string) (contract.TireSet, error) {
	hits := findTireSets(sets, ref)
	switch {
	case len(hits) == 1:
		return hits[0], nil
	case len(hits) > 1:
		return contract.TireSet{}, invalid("Tire set \"%s\" is ambiguous; use the id. Candidates: %s", ref,
			strings.Join(rows(hits, describeSet), "; "))
	}
	return contract.TireSet{}, notFound("%s has no tire set matching \"%s\". Tire sets: %s.", vehicleLabel(vehicle), ref,
		orNone(strings.Join(rows(activeSets(sets), describeSet), "; ")))
}

// vehicleTireSets is what the tools that name a vehicle and its sets start with.
func (s *session) vehicleTireSets(ref string) (contract.Asset, []contract.TireSet, error) {
	asset, err := s.resolveVehicle(ref)
	if err != nil {
		return asset, nil, err
	}
	sets, err := s.tireSetsOf(asset.ID)
	return asset, sets, err
}

// ofVehicle is a row under the vehicle it belongs to.
func ofVehicle(v contract.Asset, r row) row {
	return row{{"vehicle", v.Name}, {"vehicleId", v.ID}}.with(r...)
}

func tireSetRef() kind {
	return str().desc("Tire set: its id, or words from its season, brand, model or size, e.g. 'winter'")
}

func treadDepth() kind    { return num().min(0).max(maxTreadMm) }
func odometerValue() kind { return num().min(0).max(10_000_000) }

var listTireSets = &tool{
	name:        "list_tire_sets",
	title:       "List the tire sets of a vehicle",
	description: "The tire sets of a vehicle (id, name or plate): season, brand, model, size, DOT code and age in years, the latest tread depth in mm with a warning below the limit of the season (3 mm summer, 4 mm winter and all-season), where it is stored, the distance driven on it and which one is mounted now. Retired sets only with includeRetired: true. Add one with add_tire_set, swap with mount_tire_set, measure with record_tire_tread.",
	mode:        reading,
	input:       fields{{"vehicle", vehicleRef()}, {"includeRetired", boolean().def(false)}},
	run: handle(func(s *session, in struct {
		Vehicle        string `json:"vehicle"`
		IncludeRetired bool   `json:"includeRetired"`
	}) (result, error) {
		asset, sets, err := s.vehicleTireSets(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		if !in.IncludeRetired {
			sets = activeSets(sets)
		}
		mounted := "none mounted"
		if i := slices.IndexFunc(sets, func(t contract.TireSet) bool { return t.Mounted }); i >= 0 {
			mounted = tireLabel(sets[i]) + " mounted"
		}
		return result{
			summary: plural(len(sets), "tire set") + " on " + vehicleLabel(asset) + "; " + mounted + ".",
			data:    ofVehicle(asset, row{{"tireSets", rows(sets, tireRow)}}),
		}, nil
	}),
}

var addTireSet = &tool{
	name:        "add_tire_set",
	title:       "Add a tire set to a vehicle",
	description: "Adds a set of tires to a vehicle (id, name or plate): season (summer, winter, all_season) and, as far as known, brand, model, size ('205/55 R16 91V'), the DOT code (week and year as four digits: '2423' is week 24 of 2023), the tread depth in mm measured on measuredOn (default today), where the set is stored and when it was bought. The set is not mounted; mount it with mount_tire_set.",
	mode:        creating,
	input: fields{
		{"vehicle", vehicleRef()},
		{"season", enum(contract.TireSeasons...)},
		{"brand", str().trim().opt()},
		{"model", str().trim().opt()},
		{"size", str().trim().opt()},
		{"dot", str().trim().opt()},
		{"treadDepthMm", treadDepth().opt()},
		{"measuredOn", date().opt()},
		{"storageLocation", str().trim().opt()},
		{"purchasedOn", date().opt()},
		{"notes", str().trim().opt().desc("Markdown")},
	},
	run: handle(func(s *session, in struct {
		Vehicle         string   `json:"vehicle,omitzero"`
		Season          string   `json:"season,omitzero"`
		Brand           *string  `json:"brand,omitzero"`
		Model           *string  `json:"model,omitzero"`
		Size            *string  `json:"size,omitzero"`
		Dot             *string  `json:"dot,omitzero"`
		TreadDepthMm    *float64 `json:"treadDepthMm,omitzero"`
		MeasuredOn      *string  `json:"measuredOn,omitzero"`
		StorageLocation *string  `json:"storageLocation,omitzero"`
		PurchasedOn     *string  `json:"purchasedOn,omitzero"`
		Notes           *string  `json:"notes,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "vehicle", "measuredOn")
		if err != nil {
			return result{}, err
		}
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		set, err := send(s, contract.OpTireSetsCreate, b.set("treadMeasuredOn", in.MeasuredOn), asset.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Added " + tireLabel(set.TireSet) + " to " + vehicleLabel(asset) + "; it is not mounted yet.",
			data:    ofVehicle(asset, tireRow(set.TireSet)),
		}, nil
	}),
}

var mountTireSet = &tool{
	name:        "mount_tire_set",
	title:       "Mount a tire set",
	description: "Mounts a tire set on a vehicle (id, name or plate) and takes the set that was mounted off, on date (default today). Give the set by id or by words from it ('winter'); an ambiguous reference is reported with the candidates. odometer, in the vehicle's unit, is optional but worth giving: it is recorded as a reading and lets hauswart count the distance driven on each set (a value lower than the reading before is refused as a typo). Mounting the set that is already mounted changes nothing. A retired set cannot be mounted. Completing a tire-change task does not mount anything: do both.",
	mode:        updating,
	input: fields{
		{"vehicle", vehicleRef()},
		{"tireSet", tireSetRef()},
		{"date", date().opt()},
		{"odometer", odometerValue().opt()},
	},
	run: handle(func(s *session, in struct {
		Vehicle  string   `json:"vehicle"`
		TireSet  string   `json:"tireSet"`
		Date     *string  `json:"date"`
		Odometer *float64 `json:"odometer"`
	}) (result, error) {
		asset, sets, err := s.vehicleTireSets(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		set, err := pickTireSet(sets, asset, in.TireSet)
		if err != nil {
			return result{}, err
		}
		if set.Mounted {
			since := ""
			if on := or(set.MountedOn, ""); on != "" {
				since = " (since " + on + ")"
			}
			return result{
				summary: vehicleLabel(asset) + " already runs on " + tireLabel(set) + since + "; nothing changed.",
				data:    ofVehicle(asset, tireRow(set)),
			}, nil
		}
		previous := slices.IndexFunc(sets, func(t contract.TireSet) bool { return t.Mounted })
		b := body{}
		mounted, err := send(s, contract.OpTireSetsMount, b.set("date", in.Date).set("odometer", in.Odometer), asset.ID, set.ID)
		if err != nil {
			return result{}, err
		}
		when := present(mounted.MountedOn)
		if in.Odometer != nil {
			when = append(when, schema.Number(*in.Odometer)+" "+mounted.OdometerUnit)
		}
		summary := "Mounted " + tireLabel(mounted.TireSet) + " on " + vehicleLabel(asset)
		if len(when) > 0 {
			summary += " (" + strings.Join(when, ", ") + ")"
		}
		var tookOff any
		if previous >= 0 {
			tookOff = tireLabel(sets[previous])
			summary += "; took off " + tireLabel(sets[previous])
		}
		return result{summary: summary + ".", data: ofVehicle(asset, tireRow(mounted.TireSet).with(entry{"tookOff", tookOff}))}, nil
	}),
}

var recordTireTread = &tool{
	name:        "record_tire_tread",
	title:       "Record a tread depth",
	description: "Records a tread depth measurement in mm for a tire set of a vehicle (id, name or plate) on date (default today): the newest measurement is the set's current depth. Without tireSet the mounted set is measured. The answer says when the depth is below the limit of the season (3 mm summer, 4 mm winter and all-season). odometer, in the vehicle's unit, is optional and recorded as a reading.",
	mode:        creating,
	input: fields{
		{"vehicle", vehicleRef()},
		{"tireSet", tireSetRef().opt()},
		{"treadDepthMm", treadDepth().desc("Tread depth in millimetres")},
		{"date", date().opt()},
		{"odometer", odometerValue().opt()},
	},
	run: handle(func(s *session, in struct {
		Vehicle      string   `json:"vehicle"`
		TireSet      *string  `json:"tireSet"`
		TreadDepthMm float64  `json:"treadDepthMm"`
		Date         *string  `json:"date"`
		Odometer     *float64 `json:"odometer"`
	}) (result, error) {
		asset, sets, err := s.vehicleTireSets(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		var set contract.TireSet
		if in.TireSet != nil {
			if set, err = pickTireSet(sets, asset, *in.TireSet); err != nil {
				return result{}, err
			}
		} else {
			i := slices.IndexFunc(sets, func(t contract.TireSet) bool { return t.Mounted })
			if i < 0 {
				return result{}, invalid("No tire set is mounted on %s; say which one to measure with tireSet. Tire sets: %s.",
					vehicleLabel(asset), orNone(strings.Join(rows(activeSets(sets), describeSet), "; ")))
			}
			set = sets[i]
		}
		b := body{"treadDepthMm": in.TreadDepthMm}
		measured, err := send(s, contract.OpTireSetsTread, b.set("date", in.Date).set("odometer", in.Odometer), set.ID)
		if err != nil {
			return result{}, err
		}
		summary := "Measured " + schema.Number(in.TreadDepthMm) + " mm on " + tireLabel(measured.TireSet) + " of " + vehicleLabel(asset) + "."
		if limit := treadLimits[measured.Season]; in.TreadDepthMm < limit {
			summary += " That is below " + schema.Number(limit) + " mm: time to plan new tires."
		}
		return result{summary: summary, data: ofVehicle(asset, tireRow(measured.TireSet))}, nil
	}),
}

var updateTireSet = &tool{
	name:        "update_tire_set",
	title:       "Change or retire a tire set",
	description: "Changes a tire set of a vehicle; only the fields passed change, as in add_tire_set, and null clears one. storageContact is a contact (id or name), e.g. the garage storing the set. retired: true retires the set (taking it off first), false brings it back. Mounting and tread depth change with mount_tire_set and record_tire_tread.",
	mode:        updating,
	input: fields{
		{"vehicle", vehicleRef()},
		{"tireSet", tireSetRef()},
		{"season", enum(contract.TireSeasons...).opt()},
		{"brand", clearable()},
		{"model", clearable()},
		{"size", clearable()},
		{"dot", clearable()},
		{"storageLocation", clearable()},
		{"storageContact", clearable()},
		{"purchasedOn", date().orNull().opt()},
		{"notes", clearable().desc("Markdown")},
		{"retired", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Vehicle         string             `json:"vehicle,omitzero"`
		TireSet         string             `json:"tireSet,omitzero"`
		Season          *string            `json:"season,omitzero"`
		Brand           schema.Opt[string] `json:"brand,omitzero"`
		Model           schema.Opt[string] `json:"model,omitzero"`
		Size            schema.Opt[string] `json:"size,omitzero"`
		Dot             schema.Opt[string] `json:"dot,omitzero"`
		StorageLocation schema.Opt[string] `json:"storageLocation,omitzero"`
		StorageContact  schema.Opt[string] `json:"storageContact,omitzero"`
		PurchasedOn     schema.Opt[string] `json:"purchasedOn,omitzero"`
		Notes           schema.Opt[string] `json:"notes,omitzero"`
		Retired         *bool              `json:"retired,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "vehicle", "tireSet", "storageContact")
		if err != nil {
			return result{}, err
		}
		asset, sets, err := s.vehicleTireSets(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		contact, err := idOf(in.StorageContact, s.contactID)
		if err != nil {
			return result{}, err
		}
		picked, err := pickTireSet(sets, asset, in.TireSet)
		if err != nil {
			return result{}, err
		}
		if b, err = changes(b.set("storageContactId", contact)); err != nil {
			return result{}, err
		}
		set, err := send(s, contract.OpTireSetsUpdate, b, picked.ID)
		if err != nil {
			return result{}, err
		}
		summary := "Saved the " + tireLabel(set.TireSet) + " of " + vehicleLabel(asset)
		if set.RetiredAt != nil {
			summary += " (retired)"
		}
		return result{summary: summary + ".", data: ofVehicle(asset, tireRow(set.TireSet))}, nil
	}),
}
