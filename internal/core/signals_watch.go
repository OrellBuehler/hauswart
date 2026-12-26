package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// SignalNeeds is what tasks and hints look at in outside systems.
type SignalNeeds struct {
	EntityIDs []string
	// Calendars: Key is what the external dates are keyed by.
	Calendars []CalendarNeed
}

type CalendarNeed struct {
	Key, EntityID string
	SummaryMatch  *string
}

// autoCompleteRulesOf are the rules of a trigger, the older autoCompleteOnReset shorthand of a counter included.
func autoCompleteRulesOf(t contract.Trigger) []contract.AutoCompleteRule {
	rules := slices.Clone(t.AutoComplete)
	if t.Type == "counter_delta" && t.AutoCompleteOnReset != nil {
		rules = append(rules, contract.AutoCompleteRule{Type: "counter_reset", EntityID: *t.EntityID,
			MinDrop: &t.AutoCompleteOnReset.MinDrop})
	}
	return rules
}

type activeTrigger struct {
	taskID  string
	trigger contract.Trigger
}

// Ids and error kinds only: titles and trigger contents are household data.
func skippedWatch(what, id string, err error) {
	logs.Error("signals.watch_skipped", err, "what", what, "id", id)
}

// activeTriggers are those of all active tasks; one that no longer parses is logged and left out.
func activeTriggers(c *app.Ctx) ([]activeTrigger, error) {
	type stored struct{ ID, Trigger string }
	rows, err := db.Query[stored](c.DB, "SELECT id, trigger FROM tasks WHERE archived_at IS NULL")
	out := make([]activeTrigger, 0, len(rows))
	for _, r := range rows {
		t, err := schema.Stored[contract.Trigger](contract.TriggerSchema, []byte(r.Trigger), "task trigger")
		if err != nil {
			skippedWatch("trigger", r.ID, err)
			continue
		}
		out = append(out, activeTrigger{r.ID, t})
	}
	return out, err
}

type storedSetting struct{ ID, Value string }

// entitiesOf reads one entity id from each stored JSON value of the query.
func entitiesOf[T any](c *app.Ctx, s *schema.S, what, query string, entity func(T) string) ([]string, error) {
	rows, err := db.Query[storedSetting](c.DB, query)
	var out []string
	for _, r := range rows {
		v, err := schema.Stored[T](s, []byte(r.Value), what)
		if err != nil {
			skippedWatch(what, r.ID, err)
			continue
		}
		out = append(out, entity(v))
	}
	return out, err
}

// WatchedEntities is what an adapter has to follow: what counter, state and calendar triggers of active tasks read, their
// auto-complete rules, preparations with a signal lead and hint reactions. Nothing outside this list is polled.
func WatchedEntities(c *app.Ctx) (SignalNeeds, error) {
	triggers, err := activeTriggers(c)
	if err != nil {
		return SignalNeeds{}, err
	}
	needs := triggerSignalNeeds(mapSlice(triggers, func(t activeTrigger) contract.Trigger { return t.trigger }))
	for _, t := range triggers {
		for _, rule := range autoCompleteRulesOf(t.trigger) {
			needs.EntityIDs = append(needs.EntityIDs, rule.EntityID)
		}
	}
	leads, err := entitiesOf(c, contract.LeadValueSchema, "preparation",
		"SELECT p.id, p.lead_value FROM task_preparations p JOIN tasks t ON t.id = p.task_id"+
			" WHERE p.lead_value IS NOT NULL AND t.archived_at IS NULL",
		func(v contract.LeadValue) string { return v.EntityID })
	if err != nil {
		return SignalNeeds{}, err
	}
	reactions, err := entitiesOf(c, contract.SignalReactionSchema, "hint",
		"SELECT h.id, h.reaction FROM asset_hints h JOIN assets a ON a.id = h.asset_id"+
			" WHERE h.reaction IS NOT NULL AND a.archived_at IS NULL",
		func(v contract.SignalReaction) string { return v.EntityID })
	if err != nil {
		return SignalNeeds{}, err
	}
	needs.EntityIDs = append(append(needs.EntityIDs, leads...), reactions...)
	slices.Sort(needs.EntityIDs)
	needs.EntityIDs = slices.Compact(needs.EntityIDs)
	return needs, nil
}

// tasksReading are the ids of the active tasks whose triggers look at one of these.
func tasksReading(c *app.Ctx, entityIDs, calendarKeys []string) ([]string, error) {
	triggers, err := activeTriggers(c)
	out := []string{}
	for _, t := range triggers {
		needs := triggerSignalNeeds([]contract.Trigger{t.trigger})
		if slices.ContainsFunc(needs.EntityIDs, func(id string) bool { return slices.Contains(entityIDs, id) }) ||
			slices.ContainsFunc(needs.Calendars, func(n CalendarNeed) bool { return slices.Contains(calendarKeys, n.Key) }) {
			out = append(out, t.taskID)
		}
	}
	return out, err
}

// signalNeedsChanged tells the adapters once the transaction is committed.
func signalNeedsChanged(c *app.Ctx) error {
	c.DB.AfterCommit(func() {
		if err := OnSignalNeedsChanged.Emit(c, struct{}{}); err != nil {
			logs.Error("signals.needs_listener_failed", err)
		}
	})
	return nil
}
