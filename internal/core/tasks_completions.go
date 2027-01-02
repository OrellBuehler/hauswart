package core

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// A client clock may run slightly ahead of the server's.
	completionFutureToleranceMS = 5 * 60 * 1000
	dayMS                       = 24 * 60 * 60 * 1000
)

type CompleteInput struct {
	Kind   string
	Source string
	UserID *string
	Note   *string
	// OccurrenceKey defaults to the occurrence the task shows now, CompletedAt to now.
	OccurrenceKey  *string
	CompletedAt    *dates.Instant
	IdempotencyKey *string
	CounterValue   *float64
	// LogsWork: a service log entry is to be written with it.
	LogsWork bool
}

func queryCompletions(c *app.Ctx, rest string, args ...any) ([]contract.Completion, error) {
	return db.Query[contract.Completion](c.DB, "SELECT c.id, c.task_id, t.title, c.kind, c.source, c.completed_at,"+
		" c.completed_date, c.user_id, coalesce(u.display_name, u.username), c.counter_value, c.occurrence_key,"+
		" c.due_date_at_completion, c.note, c.revoked_at, c.created_at FROM task_completions c"+
		" JOIN tasks t ON t.id = c.task_id LEFT JOIN users u ON u.id = c.user_id "+rest, args...)
}

func GetCompletion(c *app.Ctx, id string) (contract.Completion, error) {
	found, err := queryCompletions(c, "WHERE c.id = ?", id)
	if err != nil || len(found) == 0 {
		return contract.Completion{}, orNotFound(err, "Completion")
	}
	return found[0], nil
}

// recentCompletions are the newest ones that were not undone, of one task or of all.
func recentCompletions(c *app.Ctx, taskID *string, limit int64) ([]contract.Completion, error) {
	var f db.Filter
	f.Add("c.revoked_at IS NULL")
	if taskID != nil {
		f.Add("c.task_id = ?", *taskID)
	}
	return queryCompletions(c, f.Where()+" ORDER BY c.completed_at DESC, c.id DESC LIMIT ?", append(f.Args, limit)...)
}

type completionCursor struct {
	T  int64  `json:"t"`
	ID string `json:"id"`
}

// ListCompletions is newest first, in keyset pages, so rows added meanwhile never shift a page.
func ListCompletions(c *app.Ctx, q contract.ListCompletionsQuery) (out contract.Page[contract.Completion], err error) {
	var f db.Filter
	if q.IncludeRevoked == nil || !*q.IncludeRevoked {
		f.Add("c.revoked_at IS NULL")
	}
	if id := filled(q.TaskID); id != nil {
		f.Add("c.task_id = ?", *id)
	}
	if id := filled(q.UserID); id != nil {
		f.Add("c.user_id = ?", *id)
	}
	if cursor := filled(q.Cursor); cursor != nil {
		at, err := app.DecodeCursor[completionCursor](*cursor)
		if err != nil {
			return out, err
		}
		f.Add("c.completed_at < ? OR (c.completed_at = ? AND c.id < ?)", at.T, at.T, at.ID)
	}
	rows, err := queryCompletions(c, f.Where()+" ORDER BY c.completed_at DESC, c.id DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	out.Items, out.NextCursor = app.PageOf(rows, q.Limit, func(r contract.Completion) any {
		return completionCursor{int64(r.CompletedAt), r.ID}
	})
	return out, err
}

// taskOdometerAsset is the vehicle an entity id reads the odometer of.
func taskOdometerAsset(entityID string) (string, bool) {
	id, ok := strings.CutPrefix(entityID, "odometer:")
	return id, ok && id != ""
}

// counterSnapshot: a counter task measures from the value at its last completion, so a completion without a reading takes
// the counter's current one.
func counterSnapshot(c *app.Ctx, task row.Task, completedDate string) (*float64, error) {
	trigger, err := storedTrigger(task)
	if err != nil || trigger.Type != "counter_delta" || task.ArchivedAt != nil {
		return nil, err
	}
	// A vehicle's odometer is its readings, and a completion dated earlier counts from what the odometer showed that day.
	if vehicle, ok := taskOdometerAsset(*trigger.EntityID); ok {
		reading, err := readingOnOrBefore(c, vehicle, completedDate)
		if reading == nil {
			return nil, err
		}
		return &reading.Value, err
	}
	data, err := loadSignals(c, SignalNeeds{EntityIDs: []string{*trigger.EntityID}})
	if signal, ok := data.signals[*trigger.EntityID]; ok && signal.Fresh(c.Now) {
		return signal.Numeric, err
	}
	return nil, err
}

// settlingCompletion is the completion that settled the occurrence asked for, nil while that one is open. The reasons are the
// engine's verdict: a one-off, warranty or bill task and a condition that holds on keep showing an occurrence that is done,
// every other task shows its next one. What was only skipped can still be done.
func settlingCompletion(c *app.Ctx, task taskRecord, in CompleteInput) (*row.TaskCompletion, error) {
	if task.State == nil || !isSettled(task.State.Reasons) {
		return nil, nil
	}
	trigger, err := storedTrigger(task.Task)
	if err != nil {
		return nil, err
	}
	shown := task.State.OccurrenceKey
	// Any completion settles a one-off task, also after its date was changed.
	anyKey := trigger.Type == "one_off"
	if in.OccurrenceKey != nil && *in.OccurrenceKey != shown && !anyKey {
		return nil, nil
	}
	// A calendar whose events are all done shows no occurrence.
	anyKey = anyKey || shown == "none"
	return db.Find[row.TaskCompletion](c.DB, "WHERE task_id = ? AND revoked_at IS NULL AND kind IN (?, ?) AND (? OR occurrence_key = ?)"+
		" ORDER BY completed_at DESC, rowid DESC", task.ID, contract.CompletionKindDone, in.Kind, anyKey, shown)
}

func isSettled(reasons []string) bool {
	return slices.ContainsFunc(reasons, func(reason string) bool {
		return reason == contract.DueReasonCompleted || reason == contract.DueReasonSkipped || reason == contract.DueReasonAcknowledged
	})
}

type recorded struct {
	id string
	// replayed: the idempotency key was used for this task before. settled: the occurrence had a completion already.
	// Nothing was written in either case.
	replayed, settled bool
}

// recordCompletion writes the completion with what follows of it (stock bookings, ...) in one transaction.
func recordCompletion(c *app.Ctx, taskID string, in CompleteInput) (out recorded, err error) {
	err = c.Tx(func() error {
		task, err := getTaskRecord(c, taskID)
		if err != nil {
			return err
		}
		if task.ArchivedAt != nil {
			return app.Conflict("Archived tasks cannot be completed")
		}
		key := filled(in.IdempotencyKey)
		if key != nil {
			type owner struct{ ID, TaskID string }
			found, err := db.QueryOne[owner](c.DB, "SELECT id, task_id FROM task_completions WHERE idempotency_key = ?", *key)
			if err != nil {
				return err
			}
			if found != nil {
				if found.TaskID != taskID {
					return app.Conflict("This idempotency key was used for another task")
				}
				out = recorded{id: found.ID, replayed: true}
				return nil
			}
		}
		settling, err := settlingCompletion(c, task, in)
		if err != nil {
			return err
		}
		if settling != nil {
			if in.LogsWork || in.Note != nil && js.Trim(*in.Note) != "" {
				return app.Conflict("This task is done already").With(map[string]any{"code": contract.CompletionConflictCodeAlreadySettled})
			}
			out = recorded{id: settling.ID, settled: true}
			return nil
		}
		at := or(in.CompletedAt, c.Instant())
		if int64(at) > c.Now+completionFutureToleranceMS {
			return app.InvalidField("completedAt", "Must not be in the future")
		}
		completedDate := config.Today(int64(at))
		counter := in.CounterValue
		if counter == nil {
			if counter, err = counterSnapshot(c, task.Task, completedDate); err != nil {
				return err
			}
		}
		occurrence, dueDate := in.OccurrenceKey, (*string)(nil)
		if state := task.State; state != nil {
			if occurrence == nil && state.OccurrenceKey != "none" {
				occurrence = &state.OccurrenceKey
			}
			if occurrence != nil && *occurrence == state.OccurrenceKey {
				dueDate = state.DueDate
			}
		}
		done, err := db.Insert[row.TaskCompletion](c.DB, db.Set{
			"task_id": taskID, "completed_at": at, "completed_date": completedDate, "user_id": in.UserID, "source": in.Source,
			"kind": in.Kind, "counter_value": counter, "occurrence_key": occurrence, "due_date_at_completion": dueDate,
			"note": in.Note, "idempotency_key": in.IdempotencyKey, "created_at": c.Instant(),
		})
		if err != nil {
			return err
		}
		out.id = done.ID
		if err := OnCompletionRecorded.Emit(c, wire[CompletionFacts](done)); err != nil {
			return err
		}
		// In the same transaction, so the next request sees that the occurrence is settled.
		_, err = evaluateTask(c, taskID)
		return err
	})
	return out, err
}

// CompleteTask records that a task was done or deliberately skipped and evaluates it, so the caller sees the next due date
// at once. replayed is true when nothing was written: the idempotency key matched an earlier request, or the occurrence is
// settled already, which answers the completion that settled it.
func CompleteTask(c *app.Ctx, taskID string, in CompleteInput) (completion contract.Completion, task contract.Task, replayed bool, err error) {
	out, replayed, err := completeTask(c, taskID, in)
	return out.Completion, out.Task, replayed, err
}

func completeTask(c *app.Ctx, taskID string, in CompleteInput) (out contract.CompleteTaskResponse, replayed bool, err error) {
	done, err := recordCompletion(c, taskID, in)
	if err != nil {
		return out, false, err
	}
	if done.settled {
		out.AlreadySettled = &done.settled
	}
	if out.Completion, err = GetCompletion(c, done.id); err == nil {
		out.Task, err = GetTask(c, taskID)
	}
	return out, done.replayed || done.settled, err
}

// CompleteTaskByCaller is what the complete endpoint does: the completion, the service log entry asked for with it and
// what follows of an odometer reading it recorded.
func CompleteTaskByCaller(ctx context.Context, c *app.Ctx, taskID string, in contract.CompleteTaskRequest) (out contract.CompleteTaskResponse, replayed bool, err error) {
	// The service log request is checked first: a bad one must not leave a half-done completion.
	if in.ServiceLog != nil {
		task, err := GetTask(c, taskID)
		if err != nil {
			return out, false, err
		}
		if err := checkCompletionLog(c, task.AssetID, *in.ServiceLog); err != nil {
			return out, false, err
		}
	}
	out, replayed, err = completeTask(c, taskID, CompleteInput{
		Kind: contract.CompletionKindDone, Source: CompletionSourceFor(c.Principal, in.Source), UserID: c.UserID(),
		Note: in.Note.V, OccurrenceKey: in.OccurrenceKey, CompletedAt: in.CompletedAt, IdempotencyKey: in.IdempotencyKey,
		CounterValue: in.CounterValue, LogsWork: in.ServiceLog != nil,
	})
	if err != nil {
		return out, false, err
	}
	if replayed {
		out.ServiceLog, err = entryOfCompletion(c, out.Completion.ID)
	} else {
		// The completion may have recorded an odometer reading: the other tasks on that odometer follow now.
		var vehicle *string
		if vehicle, err = odometerAssetOfCompletion(c, out.Completion.ID); err == nil && vehicle != nil {
			err = refreshOdometerReaders(ctx, c, *vehicle)
		}
		if err == nil && in.ServiceLog != nil && out.Task.AssetID != nil {
			var entry contract.ServiceLogEntry
			entry, err = logCompletion(c, out.Completion.ID, *out.Task.AssetID, out.Task.Title, *in.ServiceLog,
				out.Completion.CompletedDate, c.UserID())
			out.ServiceLog = &entry
		}
	}
	// Read again once the entry is written: it may have resolved notes (the open note count).
	if err == nil && out.ServiceLog != nil {
		out.Task, err = GetTask(c, taskID)
	}
	return out, replayed, err
}

// SkipTaskByCaller skips the occurrence.
func SkipTaskByCaller(c *app.Ctx, taskID string, in contract.SkipTaskRequest) (out contract.CompleteTaskResponse, replayed bool, err error) {
	return completeTask(c, taskID, CompleteInput{
		Kind: contract.CompletionKindSkipped, Source: CompletionSourceFor(c.Principal, in.Source), UserID: c.UserID(),
		Note: in.Note.V, OccurrenceKey: in.OccurrenceKey, CompletedAt: in.CompletedAt, IdempotencyKey: in.IdempotencyKey,
	})
}

// undoCompletion revokes a completion and evaluates its task, which restores the previous due date. Anyone may undo, within
// a week of the completion being recorded; undoing twice is not an error.
func undoCompletion(c *app.Ctx, id, userID string) error {
	var taskID string
	err := c.Tx(func() error {
		completion, err := GetCompletion(c, id)
		if err != nil || completion.RevokedAt != nil {
			return err
		}
		if c.Now-int64(completion.CreatedAt) > contract.UndoWindowDays*dayMS {
			return app.Conflict("Completions can only be undone within " + strconv.Itoa(contract.UndoWindowDays) + " days")
		}
		if _, err := db.Update[row.TaskCompletion](c.DB, db.Set{"revoked_at": c.Instant(), "revoked_by": userID},
			"WHERE id = ?", id); err != nil {
			return err
		}
		taskID = completion.TaskID
		return OnCompletionRevoked.Emit(c, CompletionRevoked{wire[CompletionFacts](completion), userID})
	})
	if err != nil || taskID == "" {
		return err
	}
	_, err = evaluateTask(c, taskID)
	return err
}

// UndoCompletion is the caller undoing a completion.
func UndoCompletion(ctx context.Context, c *app.Ctx, id string) error {
	// Its odometer reading goes with it: the other tasks on that odometer follow.
	vehicle, err := odometerAssetOfCompletion(c, id)
	if err != nil {
		return err
	}
	if err := undoCompletion(c, id, c.User.ID); err != nil || vehicle == nil {
		return err
	}
	return refreshOdometerReaders(ctx, c, *vehicle)
}

// SnoozeTask hides a task until a day after today, or ends the snooze with nil.
func SnoozeTask(c *app.Ctx, id string, until *string) (contract.Task, error) {
	err := c.Tx(func() error {
		if err := assertExists[row.Task](c, id, "Task"); err != nil {
			return err
		}
		if until != nil && *until <= c.Today {
			return app.InvalidField("until", "Must be after today")
		}
		_, err := db.Update[row.Task](c.DB, db.Set{"snoozed_until": until}, "WHERE id = ?", id)
		return err
	})
	if err == nil {
		_, err = evaluateTask(c, id)
	}
	if err != nil {
		return contract.Task{}, err
	}
	return GetTask(c, id)
}
