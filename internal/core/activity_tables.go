package core

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
)

// activityTable says what the activity log keeps of a table. Its rows are entries of their own (entity), or belong to
// the entry of another record: more columns of it (extends), or a list of it such as the tags of a cost entry (item).
type activityTable struct {
	entity string
	area   string
	title  func(*activityRecorder, db.Values) (string, error)
	// url is SQL over the row.
	url string
	// given: the server makes the row by itself, which is nothing to tell.
	given bool
	// late puts an entry behind those of its action that say more.
	late bool

	// parentType with parentID, the column that has its id. With parentKinds the type is in that column, by one of the
	// names in activityOwners.
	parentType, parentID, parentKinds string
	extends                           bool
	item                              func(*activityRecorder, db.Values) (field, kind string, value contract.ActivityValue, err error)

	// owner is the column with the person a row is private to; NULL means everybody.
	owner  string
	fields []activityField
	states []activityState
	// skipped are the columns the log leaves out on purpose.
	skipped []string
}

// activityState is a column that is set when a record gets into a state, which is an action of its own.
type activityState struct {
	column, on, off string
	// gone: the row only waits to be removed, which is not told again.
	gone bool
}

type activityField struct {
	column, name, kind string
	// refers is the table of a reference.
	refers string
	// currency is the column of an amount's currency.
	currency string
	// list: a JSON list of values.
	list bool
	// parts are the keys of a JSON object, each a field.
	parts []activityField
	// with is a column that says the field changed although this one did not.
	with string
}

// fieldsOf makes fields of columns; `column:name` gives one another name than the column's.
func fieldsOf(like activityField, columns []string) []activityField {
	out := make([]activityField, len(columns))
	for i, column := range columns {
		f := like
		name, renamed := "", false
		if f.column, name, renamed = strings.Cut(column, ":"); !renamed {
			name = apiName(f.column)
		}
		f.name = name
		out[i] = f
	}
	return out
}

// apiName: `room_id` is roomId, `sections_json` sections.
func apiName(column string) string {
	parts := strings.Split(strings.TrimSuffix(column, "_json"), "_")
	for i, p := range parts[1:] {
		parts[i+1] = strings.ToUpper(p[:1]) + p[1:]
	}
	return strings.Join(parts, "")
}

func kept(kind string, columns ...string) []activityField {
	return fieldsOf(activityField{kind: kind}, columns)
}
func keptText(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeText, columns...)
}
func keptNumber(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeNumber, columns...)
}
func keptFlag(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeBoolean, columns...)
}
func keptDate(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeDate, columns...)
}
func keptInstant(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeInstant, columns...)
}
func keptChoice(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeChoice, columns...)
}

// noticed: that it changed, and not what it holds.
func noticed(columns ...string) []activityField {
	return kept(contract.ActivityValueTypeChanged, columns...)
}
func keptMoney(currency string, columns ...string) []activityField {
	return fieldsOf(activityField{kind: contract.ActivityValueTypeMoney, currency: currency}, columns)
}
func keptReference(table string, columns ...string) []activityField {
	return fieldsOf(activityField{kind: contract.ActivityValueTypeReference, refers: table}, columns)
}
func keptReferences(table string, columns ...string) []activityField {
	return fieldsOf(activityField{kind: contract.ActivityValueTypeReference, refers: table, list: true}, columns)
}

func columnText(row db.Values, column string) string {
	s, _ := row[column].(string)
	return s
}

func titled(columns ...string) func(*activityRecorder, db.Values) (string, error) {
	return func(_ *activityRecorder, row db.Values) (string, error) {
		words := []string{}
		for _, column := range columns {
			if s := columnText(row, column); s != "" {
				words = append(words, s)
			}
		}
		return strings.Join(words, " "), nil
	}
}

// titledAs is the title of the record a column refers to.
func titledAs(table, column string) func(*activityRecorder, db.Values) (string, error) {
	return func(r *activityRecorder, row db.Values) (string, error) {
		return r.name(table, columnText(row, column))
	}
}

func displayNameOf(row db.Values) string {
	if name := columnText(row, "display_name"); name != "" {
		return name
	}
	return columnText(row, "username")
}

func referenceItem(field, table, column string) func(*activityRecorder, db.Values) (string, string, contract.ActivityValue, error) {
	return func(r *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
		v, err := r.reference(table, columnText(row, column))
		return field, contract.ActivityValueTypeReference, v, err
	}
}

// personOf is the household member or the outside person of a row of shared cost data.
func (r *activityRecorder) personOf(row db.Values) (string, error) {
	if id := columnText(row, "user_id"); id != "" {
		return r.name("users", id)
	}
	return r.name("cost_book_participants", columnText(row, "participant_id"))
}

// activityOwners are the names other tables have for a kind of record.
var activityOwners = map[string]string{
	"page": contract.ActivityEntityTypeDocPage, "cost": contract.ActivityEntityTypeCostEntry, "ai_task": contract.ActivityEntityTypeReceipt,
}

var (
	archivable = []activityState{{column: "archived_at", on: contract.ActivityActionArchived, off: contract.ActivityActionRestored}}
	revocable  = []activityState{{column: "revoked_at", on: contract.ActivityActionDeleted, gone: true}}
)

var (
	// activityNames name what has no entries of its own.
	activityNames map[string]func(*activityRecorder, db.Values) (string, error)
	// activityTables: every table is here, or in notInActivity in the test. A column of one that is neither a field, a state nor
	// skipped fails the test, so what is new is decided about.
	activityTables map[string]*activityTable
	// activityEntities are the tables by the kind of record in them.
	activityEntities = map[string]string{}
)

// The tables name each other through the recorder, which Go does not allow in the value of a variable.
func init() {
	activityNames = map[string]func(*activityRecorder, db.Values) (string, error){
		"cost_book_participants": func(r *activityRecorder, row db.Values) (string, error) {
			if name := columnText(row, "name"); name != "" {
				return name, nil
			}
			return r.name("users", columnText(row, "user_id"))
		},
		"floor_plan_rooms": titledAs("rooms", "room_id"),
	}
	activityTables = map[string]*activityTable{
		"household": {
			entity: contract.ActivityEntityTypeHousehold, area: contract.ActivityAreaHousehold, title: titled("name"), url: "'/settings/household'",
			given: true,
			fields: slices.Concat(keptText("name", "currency", "timezone"), keptDate("handover_date"), []activityField{{
				column: "settings", parts: slices.Concat(keptNumber("dueSoonDays", "defectDeadlineMonths"), keptText("digestTime"),
					// For administrators only.
					noticed("integrationHostAllowlist")),
			}}),
		},
		// Names, roles and passwords for signing in are in auth_events.
		"users": {
			entity: contract.ActivityEntityTypeUser, area: contract.ActivityAreaHousehold, url: "NULL",
			title:   func(_ *activityRecorder, row db.Values) (string, error) { return displayNameOf(row), nil },
			fields:  slices.Concat(keptText("display_name"), kept(contract.ActivityValueTypeShare, "ownership_bps")),
			skipped: []string{"username", "password_hash", "role", "locale"},
		},
		"rooms": {
			entity: contract.ActivityEntityTypeRoom, area: contract.ActivityAreaRooms, title: titled("name"), url: "'/rooms/' || id",
			fields:  keptText("name", "notes", "icon"),
			skipped: []string{"slug", "ha_area_id", "sort_order"},
		},
		"floor_plans": {
			entity: contract.ActivityEntityTypeFloorPlan, area: contract.ActivityAreaRooms, title: titled("name"), url: "'/rooms/plan'",
			fields: keptText("name"), skipped: []string{"sort_order"},
		},
		"floor_plan_rooms": {
			parentType: contract.ActivityEntityTypeFloorPlan, parentID: "plan_id",
			item: referenceItem("rooms", "rooms", "room_id"),
		},
		"floor_plan_assets": {
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			item: referenceItem("floorPlanRoomId", "floor_plan_rooms", "plan_room_id"),
		},
		"assets": {
			entity: contract.ActivityEntityTypeAsset, area: contract.ActivityAreaAssets, title: titled("name"), url: "'/assets/' || id",
			fields: slices.Concat(keptText("name"), keptChoice("kind"), keptReference("rooms", "room_id"), keptReference("assets", "parent_asset_id"),
				keptText("category", "manufacturer", "model", "serial_number", "barcode"),
				keptDate("purchase_date", "installed_date", "warranty_until", "warranty_extended_until"), keptFlag("show_on_emergency"),
				keptText("species", "light", "water_notes", "notes"), noticed("photo_attachment_id"),
				keptNumber("expected_life_years"), keptMoney("replacement_cost_currency", "replacement_cost_minor")),
			states:  archivable,
			skipped: []string{"replacement_cost_currency", "slug", "qr_slug", "warranty_source", "external_source", "external_ref"},
		},
		"vehicle_details": {
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id", extends: true,
			fields: slices.Concat(keptText("plate", "vin", "registration_number"), keptDate("first_registration"), keptChoice("fuel_type"),
				keptText("tire_size_summer", "tire_size_winter", "location:vehicleLocation"), keptChoice("odometer_unit"),
				keptReference("cost_books", "cost_book_id"), keptText("notes:vehicleNotes")),
		},
		"vehicle_models": {
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			item: func(_ *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				return "vehicleModel", contract.ActivityValueTypeText, contract.ActivityValue{Value: columnText(row, "filename")}, nil
			},
		},
		"asset_contacts": {
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			item: func(r *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				name, err := r.name("contacts", columnText(row, "contact_id"))
				return "contacts", contract.ActivityValueTypeChoice, contract.ActivityValue{Value: columnText(row, "role"), Label: filled(&name)}, err
			},
		},
		"asset_parts": {
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id", item: referenceItem("parts", "parts", "part_id"),
		},
		"asset_notes": {
			entity: contract.ActivityEntityTypeAssetNote, area: contract.ActivityAreaAssets, url: "'/assets/' || asset_id",
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			title: func(_ *activityRecorder, row db.Values) (string, error) {
				line, _, _ := strings.Cut(withoutSecrets(columnText(row, "body")), "\n")
				return js.Cut(strings.TrimSpace(line), 80), nil
			},
			fields: slices.Concat(keptText("body"), keptChoice("status"), keptReference("service_log", "service_log_id"),
				keptReference("defects", "defect_id")),
			skipped: []string{"resolved_at", "resolved_by", "created_by"},
		},
		"asset_hints": {
			entity: contract.ActivityEntityTypeAssetHint, area: contract.ActivityAreaAssets, title: titled("title"), url: "'/assets/' || asset_id",
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			fields: slices.Concat(keptText("title", "body_md"), keptChoice("kind"), keptFlag("pinned", "guest_visible"),
				keptReference("tasks", "task_id"), noticed("reaction")),
			skipped: []string{"sort_order"},
		},
		"service_log": {
			entity: contract.ActivityEntityTypeServiceLog, area: contract.ActivityAreaAssets, title: titled("title"), url: "'/assets/' || asset_id",
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			fields: slices.Concat(keptText("title"), keptDate("date"), keptChoice("kind"), keptText("description_md"),
				keptReference("contacts", "contact_id"), keptMoney("currency", "cost_minor"), keptNumber("odometer"), keptText("performed_by")),
			skipped: []string{"currency", "completion_id", "cost_entry_id", "created_by"},
		},
		"odometer_readings": {
			entity: contract.ActivityEntityTypeOdometerReading, area: contract.ActivityAreaVehicles, late: true, url: "'/assets/' || asset_id",
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			fields:  slices.Concat(keptNumber("value"), keptDate("date"), keptText("note")),
			skipped: []string{"source", "source_id", "created_by"},
		},
		"tire_sets": {
			entity: contract.ActivityEntityTypeTireSet, area: contract.ActivityAreaVehicles, title: titled("brand", "model", "size"), url: "'/assets/' || asset_id",
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			fields: slices.Concat(keptChoice("season"), keptText("brand", "model", "size", "dot"), keptFlag("mounted"), keptNumber("tread_depth_mm"),
				keptDate("tread_measured_on"), keptText("storage_location"), keptReference("contacts", "storage_contact_id"),
				keptDate("purchased_on"), keptText("notes")),
			states: []activityState{{column: "retired_at", on: contract.ActivityActionArchived, off: contract.ActivityActionRestored}},
		},
		"fuel_logs": {
			entity: contract.ActivityEntityTypeFuelLog, area: contract.ActivityAreaVehicles, title: titled("station"), url: "'/assets/' || asset_id",
			parentType: contract.ActivityEntityTypeAsset, parentID: "asset_id",
			fields: slices.Concat(keptDate("date"), keptNumber("odometer", "quantity"), keptChoice("unit"), keptMoney("currency", "amount_minor"),
				keptFlag("full_tank", "missed_previous"), keptText("station", "notes")),
			skipped: []string{"currency", "cost_entry_id", "created_by"},
		},
		"tasks": {
			entity: contract.ActivityEntityTypeTask, area: contract.ActivityAreaTasks, title: titled("title"), url: "'/tasks/' || id",
			fields: slices.Concat(keptText("title", "description_md"), keptChoice("category", "priority"), kept(contract.ActivityValueTypeJSON, "trigger"),
				keptReference("assets", "asset_id"), keptReference("rooms", "room_id"), keptChoice("assign_mode"),
				keptReferences("users", "assignee_user_ids", "rotation_order"), keptChoice("rotation_strategy", "notify_mode"),
				keptNumber("effort_minutes", "grace_days", "due_soon_days"), keptDate("snoozed_until"), keptText("external_url"), noticed("steps_source"),
				keptMoney("expected_cost_currency", "expected_cost_minor")),
			states:  archivable,
			skipped: []string{"expected_cost_currency", "assignee_user_id", "source", "external_source", "external_ref", "created_by"},
		},
		"task_steps": {
			parentType: contract.ActivityEntityTypeTask, parentID: "task_id",
			item: func(_ *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				text := strings.TrimSpace(columnText(row, "title") + "\n" + columnText(row, "body"))
				return "steps", contract.ActivityValueTypeText, contract.ActivityValue{Value: withoutSecrets(text)}, nil
			},
		},
		"task_parts": {
			parentType: contract.ActivityEntityTypeTask, parentID: "task_id",
			item: func(r *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				name, err := r.name("parts", columnText(row, "part_id"))
				return "parts", contract.ActivityValueTypeNumber, contract.ActivityValue{Value: cellText(row["qty"]), Label: filled(&name)}, err
			},
		},
		"task_preparations": {
			entity: contract.ActivityEntityTypeTaskPreparation, area: contract.ActivityAreaTasks, title: titled("title"), url: "'/tasks/' || task_id",
			parentType: contract.ActivityEntityTypeTask, parentID: "task_id",
			fields: slices.Concat(keptText("title"), keptChoice("kind"), keptNumber("lead_days"), noticed("lead_value"),
				keptReference("parts", "part_id"), keptNumber("qty")),
			skipped: []string{"sort_order"},
		},
		"task_prep_completions": {
			parentType: contract.ActivityEntityTypeTaskPreparation, parentID: "prep_id",
			item: func(_ *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				return "completedAt", contract.ActivityValueTypeInstant, contract.ActivityValue{Value: instantText(row["completed_at"])}, nil
			},
		},
		"task_completions": {
			entity: contract.ActivityEntityTypeTaskCompletion, area: contract.ActivityAreaTasks, title: titledAs("tasks", "task_id"), url: "'/tasks/' || task_id",
			parentType: contract.ActivityEntityTypeTask, parentID: "task_id",
			fields: slices.Concat(keptChoice("kind"), keptInstant("completed_at"), keptReference("users", "user_id"), keptNumber("counter_value"),
				keptText("note")),
			states:  []activityState{{column: "revoked_at", on: contract.ActivityActionUndone}},
			skipped: []string{"completed_date", "source", "occurrence_key", "due_date_at_completion", "idempotency_key", "revoked_by"},
		},
		"appointments": {
			entity: contract.ActivityEntityTypeAppointment, area: contract.ActivityAreaAppointments, title: titled("title"), url: "'/appointments/' || id",
			fields: slices.Concat(keptText("title"), keptChoice("status"), keptFlag("all_day"), keptInstant("starts_at", "ends_at"),
				keptDate("start_date", "end_date"), keptText("location"), keptReference("tasks", "task_id"), keptReference("assets", "asset_id"),
				keptReference("contacts", "contact_id"), keptText("notes")),
			skipped: []string{"occurrence_key", "created_by_user_id"},
		},
		"contacts": {
			entity: contract.ActivityEntityTypeContact, area: contract.ActivityAreaContacts, title: titled("name"), url: "'/contacts/' || id",
			fields: slices.Concat(keptText("name", "company"), keptChoice("kind"), keptText("phone", "email", "url", "address", "notes"),
				keptFlag("emergency", "guest_visible")),
			skipped: []string{"sort_order", "external_source", "external_ref"},
		},
		"defects": {
			entity: contract.ActivityEntityTypeDefect, area: contract.ActivityAreaDefects, url: "'/defects/' || id",
			title: func(_ *activityRecorder, row db.Values) (string, error) {
				return "#" + cellText(row["number"]) + " " + columnText(row, "title"), nil
			},
			fields: slices.Concat(keptText("title", "description_md"), keptChoice("status", "severity"), keptReference("rooms", "room_id"),
				keptReference("assets", "asset_id"), keptText("location_detail"), keptDate("discovered_on", "reported_on"),
				keptReference("contacts", "responsible_contact_id"), keptDate("deadline_date"), keptChoice("deadline_source"),
				keptDate("fixed_on"), keptText("resolution_md")),
			skipped: []string{"number", "cost_entry_id", "created_by"},
		},
		"defect_events": {
			parentType: contract.ActivityEntityTypeDefect, parentID: "defect_id",
			item: func(_ *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				// The others say what the fields of the defect say.
				if columnText(row, "type") != contract.DefectEventTypeCorrespondence {
					return "", "", contract.ActivityValue{}, nil
				}
				return "correspondence", contract.ActivityValueTypeText, contract.ActivityValue{Value: withoutSecrets(columnText(row, "body_md"))}, nil
			},
		},
		"parts": {
			entity: contract.ActivityEntityTypePart, area: contract.ActivityAreaParts, title: titled("name"), url: "'/parts/' || id",
			fields: slices.Concat(keptText("name", "part_number", "supplier", "shop_url"), keptMoney("currency", "unit_price_minor"),
				keptNumber("stock_count", "min_stock", "reorder_qty", "lead_time_days"), keptInstant("ordered_at"), keptNumber("ordered_qty"),
				keptText("notes")),
			states:  archivable,
			skipped: []string{"currency"},
		},
		"part_movements": {
			entity: contract.ActivityEntityTypePartMovement, area: contract.ActivityAreaParts, late: true, title: titledAs("parts", "part_id"), url: "'/parts/' || part_id",
			parentType: contract.ActivityEntityTypePart, parentID: "part_id",
			fields:  slices.Concat(keptNumber("delta"), keptChoice("reason"), keptText("note")),
			skipped: []string{"user_id", "completion_id", "at"},
		},
		"doc_pages": {
			entity: contract.ActivityEntityTypeDocPage, area: contract.ActivityAreaDocs, title: titled("title"), url: "'/docs/' || slug",
			fields: slices.Concat(keptText("title"), keptChoice("section"), keptReference("assets", "asset_id"), keptReference("rooms", "room_id"),
				keptFlag("guest_visible", "pinned"),
				// The text without its secret blocks.
				[]activityField{{column: "plain_text", name: "bodyMd", kind: contract.ActivityValueTypeText, with: "body_md"}}),
			states: archivable,
			skipped: []string{"slug", "rendered_html_member", "rendered_html_guest", "headings_json", "sort_order", "rev",
				"updated_by"},
		},
		// What somebody took back is not kept here either.
		"comments": {
			entity: contract.ActivityEntityTypeComment, late: true, parentKinds: "entity_type", parentID: "entity_id",
			fields:  noticed("body_md"),
			states:  []activityState{{column: "deleted_at", on: contract.ActivityActionDeleted, gone: true}},
			skipped: []string{"user_id", "body_html", "edited_at"},
		},
		"attachments": {
			entity: contract.ActivityEntityTypeAttachment, late: true, title: titled("filename"), parentKinds: "owner_type", parentID: "owner_id",
			fields:  slices.Concat(keptText("filename", "caption"), keptFlag("guest_visible")),
			skipped: []string{"sha256", "path", "thumb_path", "mime", "size", "width", "height", "uploaded_by"},
		},
		// The title of a document is only for those whose own account may read it.
		"document_links": {
			entity: contract.ActivityEntityTypeDocumentLink, late: true, title: titled("label"), parentKinds: "owner_type", parentID: "owner_id",
			fields:  slices.Concat(keptChoice("role"), keptText("label")),
			skipped: []string{"provider", "external_id", "connection_id", "created_by"},
		},
		"insurance_policies": {
			entity: contract.ActivityEntityTypeInsurancePolicy, area: contract.ActivityAreaInsurance, title: titled("title"), url: "'/insurance/' || id",
			fields: slices.Concat(keptText("title"), keptChoice("type"), keptReference("contacts", "insurer_contact_id"), keptText("policy_number"),
				keptMoney("currency", "premium_minor"), keptChoice("premium_period"), keptMoney("currency", "deductible_minor"),
				keptDate("start_date", "end_date"), keptChoice("renewal"), keptNumber("cancellation_notice_months"),
				keptText("assistance_phone"), keptFlag("show_on_emergency"), keptText("notes")),
			states:  archivable,
			skipped: []string{"currency"},
		},
		"insurance_policy_assets": {
			parentType: contract.ActivityEntityTypeInsurancePolicy, parentID: "policy_id", item: referenceItem("assets", "assets", "asset_id"),
		},
		"cost_books": {
			entity: contract.ActivityEntityTypeCostBook, area: contract.ActivityAreaCosts, title: titled("name"), url: "'/settings/cost-books'",
			fields: slices.Concat(keptText("name", "icon"), keptChoice("default_split_mode"), keptFlag("tax_relevant", "is_default")),
			states: archivable, skipped: []string{"slug", "sort_order"},
		},
		"cost_book_participants": {
			parentType: contract.ActivityEntityTypeCostBook, parentID: "book_id",
			item: func(r *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				field := "participants"
				if row["archived_at"] != nil {
					field = "archivedParticipants"
				}
				v, err := r.reference("cost_book_participants", columnText(row, "id"))
				return field, contract.ActivityValueTypeReference, v, err
			},
		},
		"cost_entries": {
			entity: contract.ActivityEntityTypeCostEntry, area: contract.ActivityAreaCosts, late: true, title: titled("title"), url: "'/costs/' || id",
			fields: slices.Concat(keptText("title"), keptMoney("currency", "amount_minor"), keptDate("date"), keptChoice("category"),
				keptReference("cost_books", "book_id"), keptText("payee"), keptReference("users", "paid_by_user_id"), keptChoice("split_mode"),
				keptText("exchange_rate"), keptMoney("base_currency", "base_amount_minor"), keptReference("assets", "asset_id"),
				keptReference("rooms", "room_id"), keptReference("defects", "defect_id"), keptReference("service_log", "service_log_id"),
				keptFlag("counts_as_expense"), keptChoice("deductible"), keptFlag("review_needed"), keptReference("cost_recurrences", "recurrence_id"),
				keptText("notes")),
			skipped: []string{"currency", "base_currency", "source", "provider_connection_id", "provider_ref", "provider_url", "provider_link_id",
				"link_synced_at", "created_by", "reviewed_at", "reviewed_by_user_id", "idempotency_key", "ai_task_id", "recurrence_date"},
		},
		"cost_entry_tags": {
			parentType: contract.ActivityEntityTypeCostEntry, parentID: "entry_id", item: referenceItem("tags", "cost_tags", "tag_id"),
		},
		"cost_entry_shares": {
			parentType: contract.ActivityEntityTypeCostEntry, parentID: "entry_id",
			item: func(r *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				name, err := r.personOf(row)
				if err != nil || row["share_minor"] == nil {
					return "shares", contract.ActivityValueTypeShare, contract.ActivityValue{Value: cellText(row["share_bps"]), Label: &name}, err
				}
				v, err := r.partOfEntry(row, "share_minor", name)
				return "shareAmounts", contract.ActivityValueTypeMoney, v, err
			},
		},
		"cost_entry_payers": {
			parentType: contract.ActivityEntityTypeCostEntry, parentID: "entry_id",
			item: func(r *activityRecorder, row db.Values) (string, string, contract.ActivityValue, error) {
				name, err := r.personOf(row)
				if err != nil {
					return "", "", contract.ActivityValue{}, err
				}
				v, err := r.partOfEntry(row, "amount_minor", name)
				return "payers", contract.ActivityValueTypeMoney, v, err
			},
		},
		"cost_tags": {
			entity: contract.ActivityEntityTypeCostTag, area: contract.ActivityAreaCosts, title: titled("name"), url: "'/settings/cost-tags'",
			fields: slices.Concat(keptText("name"), keptChoice("color")),
		},
		"cost_budgets": {
			entity: contract.ActivityEntityTypeCostBudget, area: contract.ActivityAreaCosts, title: titledAs("cost_books", "book_id"), url: "'/costs/budgets'",
			fields: slices.Concat(keptReference("cost_books", "book_id"), keptChoice("category", "period"), keptMoney("currency", "amount_minor"),
				keptFlag("active")),
			skipped: []string{"currency"},
		},
		"cost_recurrences": {
			entity: contract.ActivityEntityTypeCostRecurrence, area: contract.ActivityAreaCosts, title: titled("title"), url: "'/costs/recurring/' || id",
			fields: slices.Concat(keptText("title"), keptMoney("currency", "amount_minor"), keptChoice("frequency"), keptNumber("interval", "day_of_month"),
				keptDate("start_date", "end_date"), keptFlag("active"), keptChoice("category"), keptReference("cost_books", "book_id"), keptText("payee"),
				keptReference("users", "paid_by_user_id"), keptChoice("split_mode"), noticed("shares_json"), keptReferences("users", "participant_ids_json"),
				keptReferences("cost_tags", "tag_ids_json"), keptReference("assets", "asset_id"), keptReference("rooms", "room_id"),
				keptFlag("counts_as_expense"), keptChoice("deductible"), keptText("notes")),
			skipped: []string{"currency", "next_date", "last_occurrence_date", "last_error", "created_by"},
		},
		"settlements": {
			entity: contract.ActivityEntityTypeSettlement, area: contract.ActivityAreaCosts, url: "'/costs/balances'",
			fields: slices.Concat(keptReference("users", "from_user_id"), keptReference("cost_book_participants", "from_participant_id"),
				keptReference("users", "to_user_id"), keptReference("cost_book_participants", "to_participant_id"),
				keptMoney("currency", "amount_minor"), keptDate("date"), keptReference("cost_books", "book_id"), keptText("exchange_rate"),
				keptMoney("base_currency", "base_amount_minor"), keptText("note")),
			skipped: []string{"currency", "base_currency", "created_by", "idempotency_key"},
		},
		"ai_tasks": {
			entity: contract.ActivityEntityTypeReceipt, area: contract.ActivityAreaCosts, url: "'/costs/receipts'",
			fields: slices.Concat(keptChoice("kind", "status"), keptText("note"), keptReference("cost_books", "book_id"), keptReference("assets", "asset_id"),
				keptNumber("odometer"), keptFlag("full_tank"), keptDate("fuel_date"), keptText("dismiss_reason")),
			skipped: []string{"created_by_user_id", "attachment_id", "odometer_unit", "result_json", "completed_at", "completed_via",
				"completed_by_user_id", "idempotency_key", "idempotency_digest", "claimed_by_user_id", "claimed_at"},
		},
		"connections": {
			entity: contract.ActivityEntityTypeConnection, area: contract.ActivityAreaHousehold, title: titled("kind"), url: "'/settings/integrations'",
			owner:  "user_id",
			fields: slices.Concat(keptFlag("enabled", "allow_insecure_tls"), noticed("base_url", "token_enc:token", "config_json")),
			skipped: []string{"kind", "status", "last_error", "last_ok_at", "last_checked_at",
				"consecutive_failures"},
		},
		"calendar_targets": {
			entity: contract.ActivityEntityTypeCalendarTarget, area: contract.ActivityAreaHousehold, title: titled("name"), url: "'/settings/calendar'",
			owner:  "user_id",
			fields: slices.Concat(keptText("name"), keptFlag("enabled"), noticed("config_json")),
			skipped: []string{"connection_id", "provider", "remote_calendar_id", "remote_name", "level", "capabilities_json", "status", "last_error",
				"last_ok_at", "last_checked_at", "consecutive_failures", "last_stats_json"},
		},
		"ical_feeds": {
			entity: contract.ActivityEntityTypeCalendarFeed, area: contract.ActivityAreaHousehold, title: titled("name"), url: "'/settings/calendar'",
			owner: "user_id",
			fields: slices.Concat(keptText("name"), keptChoice("scope"),
				keptFlag("include_estimated", "include_preparations", "include_defects", "include_warranties"), keptText("alarm_time"),
				keptNumber("alarm_days_before"), keptChoice("locale"), noticed("token_hash:url")),
			states:  revocable,
			skipped: []string{"token_enc", "last_fetched_at"},
		},
		"guest_links": {
			entity: contract.ActivityEntityTypeGuestLink, area: contract.ActivityAreaHousehold, title: titled("label"), url: "'/settings/guest-links'",
			fields: slices.Concat(keptText("label"), keptInstant("starts_at", "expires_at"), keptFlag("include_secrets"), []activityField{{
				column: "sections_json", parts: slices.Concat(fieldsOf(activityField{kind: contract.ActivityValueTypeChoice, list: true}, []string{"sections"}),
					keptReferences("doc_pages", "pageIds")),
			}}, keptChoice("locale"), noticed("pin_hash:pin", "token_hash:url")),
			states:  revocable,
			skipped: []string{"created_by", "pin_failures", "last_viewed_at", "view_count"},
		},
	}
	for table, t := range activityTables {
		if t.entity != "" {
			activityEntities[t.entity] = table
		}
	}
}

// partOfEntry is an amount of a person in the currency of the cost entry.
func (r *activityRecorder) partOfEntry(row db.Values, column, name string) (contract.ActivityValue, error) {
	entry, err := r.row("cost_entries", columnText(row, "entry_id"))
	currency := columnText(entry, "currency")
	return contract.ActivityValue{Value: cellText(row[column]), Label: &name, Currency: filled(&currency)}, err
}
