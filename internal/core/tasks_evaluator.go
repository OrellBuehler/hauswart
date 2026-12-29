package core

import (
	"reflect"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// defaultEffortMinutes is assumed for a task without an estimate when balancing a "fair" rotation.
	defaultEffortMinutes = 15
	fairWindowMS         = 90 * 24 * 60 * 60 * 1000

	sampleWindowMS = 100 * 24 * 60 * 60 * 1000
	// Readings typed in by a person are sparse (an odometer), so their history reaches further back.
	manualSampleWindowMS = 400 * 24 * 60 * 60 * 1000
	maxSamplesPerKey     = 2000
)

// stateToDue is the stored state as the engine's result.
func stateToDue(s row.TaskState) (engine.Due, error) {
	due := engine.Due{Status: s.Status, DueDate: s.DueDate, DueKind: s.DueKind, OccurrenceKey: s.OccurrenceKey,
		WindowStart: filled(s.WindowStart), Progress: s.Progress, Estimate: s.Estimate, Reasons: s.Reasons}
	if s.MissedCount > 0 {
		due.MissedCount = &s.MissedCount
	}
	return due, nil
}

func wireTaskState(s row.TaskState) (contract.TaskState, error) {
	return wire[contract.TaskState](s), nil
}

// triggerSignalNeeds is what the triggers look at in outside systems.
func triggerSignalNeeds(triggers []contract.Trigger) SignalNeeds {
	needs := SignalNeeds{EntityIDs: []string{}, Calendars: []CalendarNeed{}}
	for _, t := range triggers {
		switch t.Type {
		case "counter_delta":
			needs.EntityIDs = append(needs.EntityIDs, *t.EntityID)
		case "state_condition":
			needs.EntityIDs = append(needs.EntityIDs, *t.EntityID)
			if t.EstimateFrom != nil {
				needs.EntityIDs = append(needs.EntityIDs, t.EstimateFrom.EntityID)
			}
		case "ha_calendar":
			key := engine.ExternalKey(*t.EntityID, t.SummaryMatch)
			need := CalendarNeed{Key: key, EntityID: *t.EntityID, SummaryMatch: t.SummaryMatch}
			if i := slices.IndexFunc(needs.Calendars, func(n CalendarNeed) bool { return n.Key == key }); i >= 0 {
				needs.Calendars[i] = need
			} else {
				needs.Calendars = append(needs.Calendars, need)
			}
		}
	}
	slices.Sort(needs.EntityIDs)
	needs.EntityIDs = slices.Compact(needs.EntityIDs)
	return needs
}

// signalData is what the engine needs to know of the outside world.
type signalData struct {
	signals       map[string]engine.Signal
	samples       map[string][]engine.Sample
	externalDates map[string][]string
}

func loadSignals(c *app.Ctx, needs SignalNeeds) (signalData, error) {
	data := signalData{map[string]engine.Signal{}, map[string][]engine.Sample{}, map[string][]string{}}
	if len(needs.EntityIDs) > 0 {
		stored, err := db.List[row.Signal](c.DB, "WHERE key IN (?)", db.In(needs.EntityIDs))
		if err != nil {
			return data, err
		}
		var manual []string
		for _, s := range stored {
			data.signals[s.Key] = engine.Signal{Numeric: s.Numeric, Text: s.Text, ChangedAt: int64(s.ChangedAt),
				SeenAt: int64(s.SeenAt), Source: s.Source}
			if s.Source == engine.ManualSource {
				manual = append(manual, s.Key)
			}
		}
		samples, err := db.List[row.SignalSample](c.DB, "WHERE (key IN (?) AND at >= ?) OR (key IN (?) AND at >= ?) ORDER BY key, at",
			db.In(needs.EntityIDs), c.Now-sampleWindowMS, db.In(manual), c.Now-manualSampleWindowMS)
		if err != nil {
			return data, err
		}
		for _, s := range samples {
			data.samples[s.Key] = append(data.samples[s.Key], engine.Sample{At: int64(s.At), Value: s.Value})
		}
		for key, list := range data.samples {
			data.samples[key] = list[max(0, len(list)-maxSamplesPerKey):]
		}
	}
	if len(needs.Calendars) > 0 {
		keys := mapSlice(needs.Calendars, func(n CalendarNeed) string { return n.Key })
		days, err := db.List[row.ExternalDate](c.DB, "WHERE key IN (?) ORDER BY date", db.In(keys))
		if err != nil {
			return data, err
		}
		for _, d := range days {
			if list := data.externalDates[d.Key]; len(list) == 0 || list[len(list)-1] != d.Date {
				data.externalDates[d.Key] = append(list, d.Date)
			}
		}
	}
	return data, nil
}

// effortByUser is the minutes of work each person did in the last 90 days.
func effortByUser(c *app.Ctx) (map[string]float64, error) {
	type total struct {
		UserID  *string
		Minutes float64
	}
	rows, err := db.Query[total](c.DB, "SELECT c.user_id, sum(coalesce(t.effort_minutes, ?)) FROM task_completions c"+
		" JOIN tasks t ON t.id = c.task_id WHERE c.kind = 'done' AND c.revoked_at IS NULL AND c.completed_at >= ?"+
		" GROUP BY c.user_id", defaultEffortMinutes, c.Now-fairWindowMS)
	out := map[string]float64{}
	for _, r := range rows {
		if r.UserID != nil {
			out[*r.UserID] = r.Minutes
		}
	}
	return out, err
}

// evaluation is what the tasks of one run are evaluated with, read in a few queries.
type evaluation struct {
	signalData
	zone        string
	dueSoonDays int64
	completions map[string][]engine.Completion
	previous    map[string]row.TaskState
	effort      map[string]float64
}

func prepareEvaluation(c *app.Ctx, ids []string, triggers []contract.Trigger) (e evaluation, err error) {
	e = evaluation{zone: config.TimeZone(), completions: map[string][]engine.Completion{}}
	// Newest first: the engine keeps the first of equal instants, so a later completion of the same millisecond wins.
	completions, err := db.List[row.TaskCompletion](c.DB,
		"WHERE task_id IN (?) AND revoked_at IS NULL ORDER BY completed_at DESC, created_at DESC, rowid DESC", db.In(ids))
	if err != nil {
		return e, err
	}
	for _, x := range completions {
		e.completions[x.TaskID] = append(e.completions[x.TaskID], engine.Completion{ID: x.ID, CompletedAt: int64(x.CompletedAt),
			CompletedDate: x.CompletedDate, UserID: x.UserID, Kind: x.Kind, CounterValue: x.CounterValue,
			OccurrenceKey: x.OccurrenceKey})
	}
	states, err := db.List[row.TaskState](c.DB, "WHERE task_id IN (?)", db.In(ids))
	if err != nil {
		return e, err
	}
	e.previous = byID(states, func(s row.TaskState) string { return s.TaskID })
	if e.signalData, err = loadSignals(c, triggerSignalNeeds(triggers)); err != nil {
		return e, err
	}
	household, err := GetHousehold(c)
	e.dueSoonDays = household.Settings.DueSoonDays
	return e, err
}

// input is what the engine is asked about the task. Remembered between runs: the counter value the first time it is seen,
// and since when a condition holds. A condition that no longer holds forgets its start; an unavailable reading changes nothing.
func (e *evaluation) input(c *app.Ctx, task row.Task, t contract.Trigger) engine.Input {
	prev := e.previous[task.ID]
	state := engine.State{CounterBaseline: prev.CounterBaseline, ActiveSince: prev.ActiveSince, DueSince: prev.DueSince}
	if t.EntityID != nil {
		if signal, ok := e.signals[*t.EntityID]; ok && signal.Fresh(c.Now) {
			switch t.Type {
			case "counter_delta":
				if state.CounterBaseline == nil {
					state.CounterBaseline = signal.Numeric
				}
			case "state_condition":
				switch holds, unavailable := signal.Holds(*t.Op, t.Value); {
				case unavailable:
				case !holds:
					state.ActiveSince = nil
				case state.ActiveSince == nil:
					state.ActiveSince = ptr(min(signal.ChangedAt, c.Now))
				}
			}
		}
	}
	return engine.Input{
		Trigger: t, Completions: e.completions[task.ID], Signals: e.signals, Samples: e.samples, ExternalDates: e.externalDates,
		State: state, Today: c.Today, Now: c.Now, TZ: e.zone, StartedOn: dates.LocalDate(e.zone, int64(task.CreatedAt)),
		GraceDays: task.GraceDays, DueSoonDays: ptr(or(task.DueSoonDays, e.dueSoonDays)), SnoozedUntil: task.SnoozedUntil,
	}
}

// state is what the task's verdict becomes.
func (e *evaluation) state(c *app.Ctx, task row.Task, t contract.Trigger) (row.TaskState, error) {
	prev := e.previous[task.ID]
	in := e.input(c, task, t)
	due := engine.Evaluate(in)

	if task.AssignMode == contract.AssignModeRotate && task.RotationStrategy == contract.RotationStrategyFair && e.effort == nil {
		var err error
		if e.effort, err = effortByUser(c); err != nil {
			return row.TaskState{}, err
		}
	}
	fixed := task.AssigneeUserIDs
	if len(fixed) == 0 && filled(task.AssigneeUserID) != nil {
		fixed = []string{*task.AssigneeUserID}
	}
	assignees := engine.Rotation{Mode: task.AssignMode, AssigneeUserIDs: fixed, Order: task.RotationOrder,
		Strategy: task.RotationStrategy}.Assignees(in.Completions, e.effort)

	next := row.TaskState{
		TaskID: task.ID, Status: due.Status, DueDate: due.DueDate, DueKind: due.DueKind, OccurrenceKey: due.OccurrenceKey,
		WindowStart: due.WindowStart, Progress: due.Progress, Estimate: due.Estimate, MissedCount: or(due.MissedCount, 0),
		Reasons: due.Reasons, CurrentAssigneeUserIDs: assignees,
		CounterBaseline: in.State.CounterBaseline, ActiveSince: in.State.ActiveSince, EvaluatedAt: c.Instant(),
	}
	if len(assignees) > 0 {
		next.CurrentAssigneeUserID = &assignees[0]
	}
	// A condition that is met keeps the instant it first was; anything else resets it.
	if due.DueKind == "condition" && due.DueDate != nil {
		next.DueSince = ptr(or(prev.DueSince, c.Now))
	}
	return next, nil
}

const upsertTaskState = "ON CONFLICT(task_id) DO UPDATE SET status = excluded.status, due_date = excluded.due_date," +
	" due_kind = excluded.due_kind, occurrence_key = excluded.occurrence_key, window_start = excluded.window_start," +
	" progress_json = excluded.progress_json, estimate_json = excluded.estimate_json, missed_count = excluded.missed_count," +
	" reasons_json = excluded.reasons_json, current_assignee_user_id = excluded.current_assignee_user_id," +
	" current_assignee_user_ids = excluded.current_assignee_user_ids, counter_baseline = excluded.counter_baseline," +
	" active_since = excluded.active_since, due_since = excluded.due_since, evaluated_at = excluded.evaluated_at," +
	" updated_at = ?"

func (e *evaluation) write(c *app.Ctx, task row.Task, t contract.Trigger) error {
	next, err := e.state(c, task, t)
	if err != nil {
		return err
	}
	// A run that finds what the last one did keeps updated_at, so GET /sync/state only moves when a verdict does.
	updated := c.Instant()
	if prev, ok := e.previous[task.ID]; ok && sameVerdict(prev, next) {
		updated = prev.UpdatedAt
	}
	set := db.Set{
		"task_id": next.TaskID, "status": next.Status, "due_date": next.DueDate, "due_kind": next.DueKind,
		"occurrence_key": next.OccurrenceKey, "window_start": next.WindowStart, "missed_count": next.MissedCount,
		"reasons_json": next.Reasons, "current_assignee_user_id": next.CurrentAssigneeUserID,
		"current_assignee_user_ids": next.CurrentAssigneeUserIDs, "counter_baseline": next.CounterBaseline,
		"active_since": next.ActiveSince, "due_since": next.DueSince, "evaluated_at": next.EvaluatedAt,
		"progress_json": next.Progress, "estimate_json": next.Estimate,
	}
	_, err = db.InsertOr[row.TaskState](c.DB, set, upsertTaskState, updated)
	return err
}

// sameVerdict: nothing differs but when it was looked at.
func sameVerdict(prev, next row.TaskState) bool {
	next.EvaluatedAt, next.CreatedAt, next.UpdatedAt = prev.EvaluatedAt, prev.CreatedAt, prev.UpdatedAt
	return reflect.DeepEqual(prev, next)
}

// evaluateRows writes the state of each task. Without strict, a broken one is logged and counted, never fatal.
func evaluateRows(c *app.Ctx, find func() ([]row.Task, error), strict bool) (evaluated, failed int64, err error) {
	err = c.Tx(func() error {
		tasks, err := find()
		if err != nil {
			return err
		}
		skip := func(id string, err error) error {
			if strict {
				return err
			}
			failed++
			logs.Error("tasks.evaluate_failed", err, "taskId", id)
			return nil
		}
		var ids []string
		var valid []row.Task
		var triggers []contract.Trigger
		for _, task := range tasks {
			t, err := storedTrigger(task)
			if err != nil {
				if err := skip(task.ID, err); err != nil {
					return err
				}
				continue
			}
			ids, valid, triggers = append(ids, task.ID), append(valid, task), append(triggers, t)
		}
		if len(valid) == 0 {
			return nil
		}
		e, err := prepareEvaluation(c, ids, triggers)
		if err != nil {
			return err
		}
		for i, task := range valid {
			if err := e.write(c, task, triggers[i]); err != nil {
				if err := skip(task.ID, err); err != nil {
					return err
				}
				continue
			}
			evaluated++
		}
		return nil
	})
	return evaluated, failed, err
}

// evaluateTask is the new state of one task (also an archived one), nil when there is no such task.
func evaluateTask(c *app.Ctx, id string) (*contract.TaskState, error) {
	_, _, err := evaluateRows(c, func() ([]row.Task, error) { return db.List[row.Task](c.DB, "WHERE id = ?", id) }, true)
	if err != nil {
		return nil, err
	}
	s, err := db.Find[row.TaskState](c.DB, "WHERE task_id = ?", id)
	if err != nil || s == nil {
		return nil, err
	}
	state, err := wireTaskState(*s)
	return &state, err
}

// EvaluateTasks works out the state of the tasks anew (archived ones are left alone); one that fails is logged and counted.
func EvaluateTasks(c *app.Ctx, ids []string) (evaluated, failed int64, err error) {
	if len(ids) == 0 {
		return 0, 0, nil
	}
	return evaluateRows(c, func() ([]row.Task, error) {
		return db.List[row.Task](c.DB, "WHERE id IN (?) AND archived_at IS NULL", db.In(ids))
	}, false)
}

func evaluateActive(c *app.Ctx) (evaluated, failed int64, err error) {
	return evaluateRows(c, func() ([]row.Task, error) { return db.List[row.Task](c.DB, "WHERE archived_at IS NULL") }, false)
}

// EvaluateAll evaluates every task that is not archived.
func EvaluateAll(c *app.Ctx) error {
	_, _, err := evaluateActive(c)
	return err
}
