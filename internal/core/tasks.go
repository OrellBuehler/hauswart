package core

import (
	"cmp"
	"fmt"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	taskRefTaken = "A task with this external reference already exists"
	noUser       = "User does not exist"
)

// taskRecord is a task with what the API shows beside its own columns.
type taskRecord struct {
	row.Task
	AssetName, RoomName                    *string
	CommentCount, OpenNoteCount, StepCount int64
	NextAppointment                        *string
	State                                  *row.TaskState
}

func stepCountSQL(taskIDColumn string) string {
	return "(SELECT count(*) FROM task_steps WHERE task_steps.task_id = " + taskIDColumn + ")"
}

func queryTasks(c *app.Ctx, rest string, args ...any) ([]taskRecord, error) {
	return db.Query[taskRecord](c.DB, "SELECT "+row.TaskTable.Cols("t")+", a.name, r.name, "+commentCount("task", "t.id")+", "+
		openNoteCountSQL("t.asset_id")+", "+stepCountSQL("t.id")+", "+nextAppointmentSQL("t.id")+", "+row.TaskStateTable.Cols("s")+
		" FROM tasks t LEFT JOIN assets a ON a.id = t.asset_id LEFT JOIN rooms r ON r.id = t.room_id"+
		" LEFT JOIN task_state s ON s.task_id = t.id "+rest, args...)
}

func getTaskRecord(c *app.Ctx, id string) (taskRecord, error) {
	found, err := queryTasks(c, "WHERE t.id = ?", id)
	if err != nil || len(found) == 0 {
		return taskRecord{}, orNotFound(err, "Task")
	}
	return found[0], nil
}

func storedTrigger(t row.Task) (contract.Trigger, error) {
	return schema.Stored[contract.Trigger](contract.TriggerSchema, t.Trigger, "task trigger")
}

func wireTask(r taskRecord) (out contract.Task, err error) {
	out = wire[contract.Task](r, "DescriptionHTML", "Trigger", "AssigneeUserID", "NextAppointment", "State")
	if out.Trigger, err = storedTrigger(r.Task); err != nil {
		return out, err
	}
	if len(r.AssigneeUserIDs) > 0 {
		out.AssigneeUserID = &r.AssigneeUserIDs[0]
	}
	if out.NextAppointment, err = parseNextAppointment(r.NextAppointment); err != nil {
		return out, err
	}
	if r.State != nil {
		state, err := wireTaskState(*r.State)
		if err != nil {
			return out, err
		}
		out.State = &state
	}
	return out, nil
}

func wireTasks(records []taskRecord) ([]contract.Task, error) {
	out := make([]contract.Task, len(records))
	for i, r := range records {
		var err error
		if out[i], err = wireTask(r); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Overdue first, then by due date; tasks without a date (signal-based) last.
var statusRank = map[string]int{"overdue": 0, "due": 1, "open": 2, "ok": 3, "unknown": 4, "snoozed": 5}

func compareTasks(a, b taskRecord) int {
	key := func(r taskRecord) (int, string) {
		if r.State == nil {
			return statusRank["unknown"], "9999-12-31"
		}
		due, _ := stateToDue(*r.State)
		return statusRank[due.Status], or(engine.ShownDate(due), "9999-12-31")
	}
	rankA, dateA := key(a)
	rankB, dateB := key(b)
	return cmp.Or(rankA-rankB, strings.Compare(dateA, dateB), collate.Compare(a.Title, b.Title), strings.Compare(a.ID, b.ID))
}

const assignedToSQL = "EXISTS (SELECT 1 FROM json_each(s.current_assignee_user_ids) WHERE json_each.value = ?)"

// ListTasks: the assignee `me` is the caller.
func ListTasks(c *app.Ctx, q contract.ListTasksQuery) (out contract.Page[contract.Task], err error) {
	var f db.Filter
	if q.IncludeArchived == nil || !*q.IncludeArchived {
		f.Add("t.archived_at IS NULL")
	}
	for column, value := range map[string]*string{
		"t.category": q.Category, "t.asset_id": q.AssetID, "t.room_id": q.RoomID, "s.status": q.Status,
		"t.external_source": q.ExternalSource, "t.external_ref": q.ExternalRef,
	} {
		if filled(value) != nil {
			f.Add(column+" = ?", *value)
		}
	}
	if assignee := filled(q.Assignee); assignee != nil {
		if *assignee == "me" {
			assignee = c.UserID()
		}
		f.Add(assignedToSQL, assignee)
	}
	if q.HasSteps != nil {
		has := "EXISTS (SELECT 1 FROM task_steps WHERE task_steps.task_id = t.id)"
		if !*q.HasSteps {
			has = "NOT " + has
		}
		f.Add(has)
	}
	if text := filled(q.Q); text != nil {
		pattern := likePattern(*text)
		f.Add(`lower(t.title) LIKE ? ESCAPE '\' OR lower(t.description_md) LIKE ? ESCAPE '\'`, pattern, pattern)
	}
	found, err := queryTasks(c, f.Where(), f.Args...)
	if err != nil {
		return out, err
	}
	if q.Due != nil {
		found = slices.DeleteFunc(found, func(r taskRecord) bool {
			if r.State == nil {
				return true
			}
			due, _ := stateToDue(*r.State)
			return engine.DuePeriod(due, c.Today) != *q.Due
		})
	}
	slices.SortFunc(found, compareTasks)
	page, err := app.Paginate(found, q.Cursor, q.Limit)
	if err != nil {
		return out, err
	}
	out.NextCursor = page.NextCursor
	out.Items, err = wireTasks(page.Items)
	return out, err
}

func GetTask(c *app.Ctx, id string) (contract.Task, error) {
	r, err := getTaskRecord(c, id)
	if err != nil {
		return contract.Task{}, err
	}
	return wireTask(r)
}

// TaskDetail is a task with its preparations, latest completions, steps and the HTML of its description.
func TaskDetail(c *app.Ctx, id string) (out contract.TaskDetail, err error) {
	if out.Task, err = GetTask(c, id); err != nil {
		return out, err
	}
	steps, err := TaskSteps(c, id)
	if err != nil {
		return out, err
	}
	out.Steps, out.StepsSource = steps.Steps, schema.Maybe(steps.StepsSource)
	out.DescriptionHTML = noteHTML(&out.DescriptionMd)
	if out.Preparations, err = ListPreparations(c, id); err != nil {
		return out, err
	}
	out.RecentCompletions, err = recentCompletions(c, &id, contract.RecentCompletionsInDetail)
	return out, err
}

// describeTask adds the HTML of the description, for the answers that carry one task for display.
func describeTask(c *app.Ctx, id string) (contract.Task, error) {
	t, err := GetTask(c, id)
	t.DescriptionHTML = noteHTML(&t.DescriptionMd)
	return t, err
}

// assignmentColumns checks that the assignment agrees with the mode and clears what belongs to the other modes. field is
// what an error about the assignees is reported on.
func assignmentColumns(c *app.Ctx, mode string, assignees, rotation []string, field string) (db.Set, error) {
	set := db.Set{"assign_mode": mode, "assignee_user_id": nil, "assignee_user_ids": []string{}, "rotation_order": []string{}}
	known := func(ids []string) (bool, error) {
		n, err := db.Count[row.User](c.DB, "WHERE id IN (?)", db.In(ids))
		return n == int64(len(ids)), err
	}
	switch mode {
	case contract.AssignModeFixed:
		if len(assignees) == 0 {
			return nil, app.InvalidField(field, "Required when assignMode is fixed")
		}
		if len(distinct(assignees)) != len(assignees) {
			return nil, app.InvalidField(field, "The same user is listed twice")
		}
		if ok, err := known(assignees); err != nil {
			return nil, err
		} else if !ok {
			return nil, app.InvalidField(field, noUser)
		}
		set["assignee_user_id"], set["assignee_user_ids"] = assignees[0], assignees
	case contract.AssignModeRotate:
		order := distinct(rotation)
		if len(order) == 0 {
			return nil, app.InvalidField("rotationOrder", "Needs at least one user when assignMode is rotate")
		}
		if ok, err := known(order); err != nil {
			return nil, err
		} else if !ok {
			return nil, app.InvalidField("rotationOrder", noUser)
		}
		set["rotation_order"] = order
	}
	return set, nil
}

// requestedAssignees: assigneeUserIds wins over the older assigneeUserId. current is the task being changed. An older
// client knows only the first assignee and sends it back with every save: that must not remove the others.
func requestedAssignees(ids []string, single schema.Opt[string], current *row.Task) []string {
	switch {
	case ids != nil:
		return ids
	case !single.Set:
		if current == nil {
			return []string{}
		}
		return current.AssigneeUserIDs
	case single.V == nil:
		return []string{}
	case current != nil && current.AssignMode == contract.AssignModeFixed && len(current.AssigneeUserIDs) > 0 &&
		current.AssigneeUserIDs[0] == *single.V:
		return current.AssigneeUserIDs
	}
	return []string{*single.V}
}

func assigneeField(ids []string) string {
	if ids == nil {
		return "assigneeUserId"
	}
	return "assigneeUserIds"
}

func referAsset(c *app.Ctx, id *string) error {
	return refer[row.Asset](c, id, "assetId", "Asset does not exist")
}

func createTask(c *app.Ctx, in contract.CreateTaskRequest, createdBy *string) (id string, err error) {
	err = c.Tx(func() error {
		if err := referAsset(c, in.AssetID.V); err != nil {
			return err
		}
		if err := referRoom(c, in.RoomID.V); err != nil {
			return err
		}
		set, err := assignmentColumns(c, in.AssignMode, requestedAssignees(in.AssigneeUserIDs, in.AssigneeUserID, nil),
			in.RotationOrder, assigneeField(in.AssigneeUserIDs))
		if err != nil {
			return err
		}
		for column, value := range db.From(in, "assignMode", "assigneeUserId", "assigneeUserIds", "rotationOrder") {
			set[column] = value
		}
		if err := priceColumns(c, set, "expected_cost_minor", in.ExpectedCostMinor.V, "expected_cost_currency", in.ExpectedCostCurrency.V); err != nil {
			return err
		}
		// The instant the request works as of, like every completion: the engine counts time from it.
		set["created_by"], set["created_at"] = createdBy, c.Instant()
		task, err := db.Insert[row.Task](c.DB, set)
		if db.IsUnique(err) {
			return app.Conflict(taskRefTaken)
		}
		if err != nil {
			return err
		}
		id = task.ID
		return signalNeedsChanged(c)
	})
	if err != nil {
		return "", err
	}
	_, err = evaluateTask(c, id)
	return id, err
}

func CreateTask(c *app.Ctx, in contract.CreateTaskRequest, createdBy *string) (contract.Task, error) {
	id, err := createTask(c, in, createdBy)
	if err != nil {
		return contract.Task{}, err
	}
	return GetTask(c, id)
}

// CreateTaskFor is CreateTask for the caller, with the HTML of the description.
func CreateTaskFor(c *app.Ctx, in contract.CreateTaskRequest) (contract.Task, error) {
	id, err := createTask(c, in, c.UserID())
	if err != nil {
		return contract.Task{}, err
	}
	return describeTask(c, id)
}

// observationKey is what the remembered observations (counter baseline, since when a condition holds) are about.
func observationKey(t contract.Trigger) string {
	switch t.Type {
	case "counter_delta":
		return "c:" + *t.EntityID
	case "state_condition":
		return fmt.Sprintf("s:%s:%s:%v", *t.EntityID, *t.Op, t.Value)
	}
	return ""
}

func updateTask(c *app.Ctx, id string, patch contract.UpdateTaskRequest) error {
	err := c.Tx(func() error {
		current, err := getTaskRecord(c, id)
		if err != nil {
			return err
		}
		if err := referAsset(c, patch.AssetID.V); err != nil {
			return err
		}
		if err := referRoom(c, patch.RoomID.V); err != nil {
			return err
		}
		set := db.From(patch, "assignMode", "assigneeUserId", "assigneeUserIds", "rotationOrder", "archived")
		if patch.AssignMode != nil || patch.AssigneeUserID.Set || patch.AssigneeUserIDs != nil || patch.RotationOrder != nil {
			rotation := patch.RotationOrder
			if rotation == nil {
				rotation = current.RotationOrder
			}
			assignment, err := assignmentColumns(c, or(patch.AssignMode, current.AssignMode),
				requestedAssignees(patch.AssigneeUserIDs, patch.AssigneeUserID, &current.Task), rotation,
				assigneeField(patch.AssigneeUserIDs))
			if err != nil {
				return err
			}
			for column, value := range assignment {
				set[column] = value
			}
		}
		if patch.ExpectedCostMinor.Set || patch.ExpectedCostCurrency.Set {
			if err := priceColumns(c, set, "expected_cost_minor", patch.ExpectedCostMinor.Or(current.ExpectedCostMinor),
				"expected_cost_currency", patch.ExpectedCostCurrency.Or(current.ExpectedCostCurrency)); err != nil {
				return err
			}
		}
		if patch.Trigger != nil {
			before, err := storedTrigger(current.Task)
			if err != nil {
				return err
			}
			// The baseline of another counter or the start of another condition would be wrong here.
			if observationKey(*patch.Trigger) != observationKey(before) {
				if _, err := db.Update[row.TaskState](c.DB, db.Set{"counter_baseline": nil, "active_since": nil, "due_since": nil},
					"WHERE task_id = ?", id); err != nil {
					return err
				}
			}
		}
		if patch.Archived != nil {
			set["archived_at"] = archivedAt(c, *patch.Archived, current.ArchivedAt)
		}
		if _, err := db.Update[row.Task](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		return signalNeedsChanged(c)
	})
	if err != nil {
		return err
	}
	_, err = evaluateTask(c, id)
	return err
}

func UpdateTask(c *app.Ctx, id string, patch contract.UpdateTaskRequest) (contract.Task, error) {
	if err := updateTask(c, id, patch); err != nil {
		return contract.Task{}, err
	}
	return GetTask(c, id)
}

// ChangeTask is UpdateTask with the HTML of the description.
func ChangeTask(c *app.Ctx, id string, patch contract.UpdateTaskRequest) (contract.Task, error) {
	if err := updateTask(c, id, patch); err != nil {
		return contract.Task{}, err
	}
	return describeTask(c, id)
}

// DeleteTask removes the task with everything that belongs to it, attachments included. Archive to keep the history.
func DeleteTask(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		steps, err := db.Query[string](c.DB, "SELECT id FROM task_steps WHERE task_id = ?", id)
		if err != nil {
			return err
		}
		if err := deleteByID[row.Task](c, id, "Task"); err != nil {
			return err
		}
		if err := removeOwnedAttachments(c, "task", id); err != nil {
			return err
		}
		return removeOwnedAttachments(c, "task_step", steps...)
	})
}

// PreviewTask is what the engine says about a trigger that has never been completed; nothing is stored.
func PreviewTask(c *app.Ctx, in contract.PreviewTaskRequest) (contract.DueResult, error) {
	zone := config.TimeZone()
	today, now := c.Today, c.Now
	if in.Today != nil {
		today = *in.Today
		now = dates.ZonedInstant(today, "12:00", zone)
	}
	household, err := GetHousehold(c)
	if err != nil {
		return contract.DueResult{}, err
	}
	return engine.Evaluate(engine.Input{
		Trigger: in.Trigger, Today: today, Now: now, TZ: zone, GraceDays: or(in.GraceDays, 0),
		DueSoonDays: ptr(or(in.DueSoonDays, household.Settings.DueSoonDays)),
	}), nil
}

// CompletionSourceFor is who did it, as the record says: a session is `manual` unless it says it came from a QR code or
// a notification; a token is attributed by what it is.
func CompletionSourceFor(p *app.Principal, requested *string) string {
	if p.Token == nil {
		return or(requested, contract.CompletionSourceManual)
	}
	switch p.Token.Kind {
	case contract.TokenKindMCP:
		return contract.CompletionSourceMCP
	case contract.TokenKindHA:
		return contract.CompletionSourceHA
	}
	return contract.CompletionSourceAPI
}
