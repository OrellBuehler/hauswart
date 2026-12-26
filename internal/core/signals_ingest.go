package core

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
)

type IngestSummary struct {
	// Changed are the readings whose value differs from the stored one or is new.
	Changed, Skipped, AutoCompleted, ReactionsScheduled, ReactionsFired, Evaluated int64
}

// sameState compares a state with the one a rule names, without looking at case and surrounding space.
func sameState(state *string, wanted string) bool {
	return state != nil && strings.ToLower(js.Trim(*state)) == strings.ToLower(js.Trim(wanted))
}

// ruleMatches: whether a change of the rule's signal is the event the rule waits for.
func ruleMatches(rule contract.AutoCompleteRule, prev, next SignalValue) bool {
	if rule.Type == "counter_reset" {
		return prev.Numeric != nil && next.Numeric != nil && engine.CounterReset(*prev.Numeric, *next.Numeric, *rule.MinDrop)
	}
	return sameState(next.Text, *rule.To) && !sameState(prev.Text, *rule.To) &&
		(rule.From == nil || sameState(prev.Text, *rule.From))
}

// applyAutoComplete completes the tasks whose rules match a change: a counter that dropped, a state that became the awaited
// one. The idempotency key names the task and the transition, so the same change completes nothing twice while the next one
// completes again. The first sight of a signal is no change. It answers the ids of the completed tasks.
func applyAutoComplete(c *app.Ctx, changes []SignalChange) (completed []string, err error) {
	moved := slices.DeleteFunc(slices.Clone(changes), func(change SignalChange) bool { return change.Prev == nil })
	if len(moved) == 0 {
		return nil, nil
	}
	triggers, err := activeTriggers(c)
	if err != nil {
		return nil, err
	}
	for _, t := range triggers {
		rules := autoCompleteRulesOf(t.trigger)
		for _, change := range moved {
			i := slices.IndexFunc(rules, func(r contract.AutoCompleteRule) bool {
				return r.EntityID == change.Key && ruleMatches(r, *change.Prev, change.Next)
			})
			if i < 0 {
				continue
			}
			in := CompleteInput{Kind: contract.CompletionKindDone, Source: contract.CompletionSourceHA, CompletedAt: ptr(c.Instant()),
				IdempotencyKey: ptr(fmt.Sprintf("auto:%s:%s:%d", t.taskID, change.Key, change.Next.ChangedAt))}
			if rules[i].Type == "counter_reset" {
				in.CounterValue = change.Next.Numeric
			}
			if _, _, _, err := CompleteTask(c, t.taskID, in); err != nil {
				logs.Error("signals.auto_complete_failed", err, "taskId", t.taskID)
			} else {
				completed = append(completed, t.taskID)
			}
			break
		}
	}
	return completed, nil
}

// settleSignalChanges is what follows a change of stored readings, whoever stored them: auto-complete, hint reactions,
// evaluation of the tasks that read a changed signal and the announcement of what became due. Never inside a transaction.
func settleSignalChanges(ctx context.Context, c *app.Ctx, changes []SignalChange) (s IngestSummary, err error) {
	if len(changes) == 0 {
		return s, nil
	}
	completed, err := applyAutoComplete(c, changes)
	if err != nil {
		return s, err
	}
	s.AutoCompleted = int64(len(completed))
	if s.ReactionsScheduled, err = scheduleReactions(c, changes); err != nil {
		return s, err
	}
	affected, err := tasksReading(c, mapSlice(changes, func(change SignalChange) string { return change.Key }), nil)
	if err != nil {
		return s, err
	}
	if s.Evaluated, _, err = EvaluateTasks(c, affected); err != nil {
		return s, err
	}
	if s.ReactionsFired, _, err = processDueReactions(ctx, c); err != nil {
		return s, err
	}
	_, err = generateNotifications(ctx, c)
	return s, err
}

// IngestSignals is the one entry point of an adapter: it stores the readings and lets tasks and hints react.
func IngestSignals(ctx context.Context, c *app.Ctx, readings []SignalReading, source string) (IngestSummary, error) {
	changes, skipped, err := upsertSignals(c, readings, source)
	if err != nil {
		return IngestSummary{}, err
	}
	summary, err := settleSignalChanges(ctx, c, changes)
	summary.Changed, summary.Skipped = int64(len(changes)), skipped
	return summary, err
}

// AfterCalendarSync evaluates the tasks that read these calendars and answers how many.
func AfterCalendarSync(ctx context.Context, c *app.Ctx, keys []string) (int64, error) {
	if len(keys) == 0 {
		return 0, nil
	}
	ids, err := tasksReading(c, nil, keys)
	if err != nil {
		return 0, err
	}
	evaluated, _, err := EvaluateTasks(c, ids)
	if err != nil {
		return evaluated, err
	}
	_, err = generateNotifications(ctx, c)
	return evaluated, err
}
