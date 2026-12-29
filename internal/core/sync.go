package core

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

func commentsSource(types ...string) string {
	return "comments WHERE entity_type IN ('" + strings.Join(types, "','") + "')"
}

func attachmentsSource(types ...string) string {
	return "attachments WHERE owner_type IN ('" + strings.Join(types, "','") + "')"
}

var (
	// Every cost row a total, a share or a "costs" figure of another screen is worked out from.
	costFigures = []string{"cost_entries", "cost_entry_shares", "cost_entry_payers", "cost_books", "cost_book_participants"}
	// The rows whose title a document link names its owner by.
	linkOwners = []string{"assets", "rooms", "doc_pages", "tasks", "defects", "service_log", "parts", "contacts", "cost_entries",
		"insurance_policies"}
)

// syncTopic is what stands behind a topic: each source is a table, or the part of one the topic shows (a `?` in it is the
// caller's id). today: what the topic's screens show depends on the household's day.
type syncTopic struct {
	sources []string
	today   bool
}

// A topic lists the tables of its own data and every table whose rows its screens show by name, number or link, so the
// token moves when any of them does: too much costs a read that was not needed, too little is a screen that stays wrong.
var syncTopics = map[string]syncTopic{
	contract.SyncTopicHousehold: {sources: []string{"household", "users"}},
	contract.SyncTopicTasks: {today: true, sources: []string{"tasks", "task_state", "task_completions", "task_preparations",
		"task_prep_completions", "task_steps", "task_parts", "parts", "assets", "rooms", "users", "appointments", "asset_notes",
		"household", commentsSource("task"), attachmentsSource("task", "task_step")}},
	contract.SyncTopicAppointments: {sources: []string{"appointments", "tasks", "assets", "contacts", "users",
		commentsSource("appointment"), attachmentsSource("appointment")}},
	contract.SyncTopicAssets: {today: true, sources: slices.Concat([]string{"assets", "rooms", "users", "vehicle_details",
		"odometer_readings", "asset_hints", "asset_notes", "service_log", "asset_contacts", "contacts", "asset_parts", "parts",
		"insurance_policies", "insurance_policy_assets", "tasks"}, costFigures, []string{
		commentsSource("asset", "service_log", "asset_hint"), attachmentsSource("asset", "service_log", "asset_hint", "asset_note")})},
	contract.SyncTopicRooms:    {sources: []string{"rooms", commentsSource("room"), attachmentsSource("room")}},
	contract.SyncTopicContacts: {sources: []string{"contacts", "asset_contacts", "assets", commentsSource("contact"), attachmentsSource("contact")}},
	contract.SyncTopicDefects: {sources: slices.Concat([]string{"defects", "defect_events", "users", "rooms", "assets", "contacts",
		"service_log", "tasks"}, costFigures, []string{commentsSource("defect"), attachmentsSource("defect")})},
	contract.SyncTopicParts: {today: true, sources: []string{"parts", "asset_parts", "task_parts", "part_movements", "users",
		"assets", "tasks", "task_state", "task_preparations", commentsSource("part"), attachmentsSource("part")}},
	contract.SyncTopicCosts: {today: true, sources: slices.Concat(costFigures, []string{"cost_tags", "cost_entry_tags",
		"cost_budgets", "cost_recurrences", "settlements", "ai_tasks", "vehicle_details", "users", "assets", "rooms", "defects",
		"service_log", "fuel_logs", "household", "tasks", "cost_forecast_choices", "finance_suggestions WHERE user_id = ?",
		commentsSource("cost"), attachmentsSource("cost", "ai_task")})},
	contract.SyncTopicDocs: {sources: []string{"doc_pages", "doc_page_revisions", "users", commentsSource("doc_page"),
		attachmentsSource("page")}},
	contract.SyncTopicDocuments: {sources: slices.Concat([]string{"document_links",
		"external_documents WHERE connection_id IN (SELECT id FROM connections WHERE user_id = ?)",
		"document_uploads WHERE user_id = ?"}, linkOwners)},
	contract.SyncTopicInsurance: {sources: []string{"insurance_policies", "insurance_policy_assets", "assets", "contacts", "tasks",
		commentsSource("insurance_policy"), attachmentsSource("insurance_policy")}},
	contract.SyncTopicVehicles: {today: true, sources: slices.Concat([]string{"vehicle_details", "vehicle_models",
		"odometer_readings", "tire_sets", "tire_set_events", "fuel_logs", "assets", "contacts", "household", "tasks",
		"task_state"}, costFigures, []string{attachmentsSource("tire_set")})},
	contract.SyncTopicNotifications: {sources: []string{"notifications WHERE user_id = ? OR user_id IS NULL",
		"notification_prefs WHERE user_id = ?", "notification_targets WHERE user_id = ?"}},
	contract.SyncTopicFloorPlans: {sources: []string{"floor_plans", "floor_plan_rooms", "floor_plan_assets", "rooms", "assets"}},
}

// syncStat is the number of rows of a source and the newest change among them; a table without a timestamp of its own is
// only counted, its parent row is written with it.
func syncStat(c *app.Ctx, source string) (string, error) {
	name, _, _ := strings.Cut(source, " ")
	newest := "0"
	for _, t := range row.Tables {
		if t.Name == name && slices.ContainsFunc(t.Columns, func(col db.Column) bool { return col.Name == "updated_at" }) {
			newest = "coalesce(max(updated_at), 0)"
		}
	}
	var args []any
	if strings.Contains(source, "?") {
		args = []any{c.User.ID}
	}
	return db.Value[string](c.DB, "SELECT count(*) || '.' || "+newest+" FROM "+source, args...)
}

// SyncState is one opaque token per topic: a hash of the statistics of its sources, plus the day for a topic that shows
// something relative to it. A source several topics read is read once; no row is loaded.
func SyncState(c *app.Ctx) (contract.SyncState, error) {
	out := contract.SyncState{Today: c.Today, Topics: map[string]string{}}
	stats := map[string]string{}
	for _, name := range contract.SyncTopics {
		topic := syncTopics[name]
		values := make([]string, len(topic.sources))
		for i, source := range topic.sources {
			stat, read := stats[source]
			if !read {
				var err error
				if stat, err = syncStat(c, source); err != nil {
					return out, err
				}
				stats[source] = stat
			}
			values[i] = stat
		}
		var day *string
		if topic.today {
			day = &c.Today
		}
		hashed, err := json.Marshal([]any{name, values, day})
		if err != nil {
			return out, err
		}
		sum := sha256.Sum256(hashed)
		out.Topics[name] = hex.EncodeToString(sum[:8])
	}
	return out, nil
}
