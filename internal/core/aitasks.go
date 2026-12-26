package core

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// aiTask is a task of the receipt queue with the names its references stand for.
type aiTask struct {
	row.AITask
	CreatedByName, CompletedByName, ClaimedByName, BookName, AssetName, VehicleUnit *string
	Rowid                                                                           int64
}

// aiTaskResult is what a done task was booked as, as result_json holds it.
type aiTaskResult struct {
	CreatedCostIDs    []string `json:"createdCostIds"`
	CreatedFuelLogIDs []string `json:"createdFuelLogIds"`
	Note              *string  `json:"note"`
}

func (t aiTask) result() (*aiTaskResult, error) {
	if t.Result == nil {
		return nil, nil
	}
	var out aiTaskResult
	return &out, json.Unmarshal(t.Result, &out)
}

func queryAITasks(c *app.Ctx, rest string, args ...any) ([]aiTask, error) {
	return db.Query[aiTask](c.DB, "SELECT "+row.AITaskTable.Cols("t")+`,
		coalesce(u.display_name, u.username), coalesce(closer.display_name, closer.username),
		coalesce(claimer.display_name, claimer.username), b.name, a.name, v.odometer_unit, t.rowid
		FROM ai_tasks t
		LEFT JOIN users u ON u.id = t.created_by_user_id
		LEFT JOIN users closer ON closer.id = t.completed_by_user_id
		LEFT JOIN users claimer ON claimer.id = t.claimed_by_user_id
		LEFT JOIN cost_books b ON b.id = t.book_id
		LEFT JOIN assets a ON a.id = t.asset_id
		LEFT JOIN vehicle_details v ON v.asset_id = t.asset_id `+rest, args...)
}

func findAITask(c *app.Ctx, id string) (aiTask, error) {
	tasks, err := queryAITasks(c, "WHERE t.id = ?", id)
	if err != nil || len(tasks) == 0 {
		return aiTask{}, orNotFound(err, "Task")
	}
	return tasks[0], nil
}

// claimIsActive says whether a lease taken at claimedAt still lasts at now.
func claimIsActive(claimedAt *dates.Instant, now int64) bool {
	return claimedAt != nil && now < int64(*claimedAt)+contract.AITaskClaimMinutes*60_000
}

// aiTaskCostSQL reads a cost entry as a task shows it, with the fuel log entry that booked it.
const aiTaskCostSQL = `SELECT e.id, e.date, e.title, e.amount_minor, e.currency, e.review_needed,
	(SELECT f.id FROM fuel_logs f WHERE f.cost_entry_id = e.id LIMIT 1)`

// fuelEntries is the cost entry each of the fuel log entries booked; a free fill has none.
func fuelEntries(c *app.Ctx, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := db.Query[struct{ ID, CostEntryID string }](c.DB,
		"SELECT id, cost_entry_id FROM fuel_logs WHERE id IN (?) AND cost_entry_id IS NOT NULL", db.In(ids))
	for _, r := range rows {
		out[r.ID] = r.CostEntryID
	}
	return out, err
}

// entryIDs are the cost entries a result stands for: those it names and those of its fuel log entries.
func (r aiTaskResult) entryIDs(fuel map[string]string) []string {
	ids := slices.Clone(r.CreatedCostIDs)
	for _, id := range r.CreatedFuelLogIDs {
		if entry := fuel[id]; entry != "" {
			ids = append(ids, entry)
		}
	}
	return distinct(ids)
}

func wireAITasks(c *app.Ctx, tasks []aiTask) ([]contract.AITask, error) {
	var fileIDs, taskIDs, fuelIDs []string
	results := make([]*aiTaskResult, len(tasks))
	for i, t := range tasks {
		result, err := t.result()
		if err != nil {
			return nil, err
		}
		if result != nil {
			fuelIDs = append(fuelIDs, result.CreatedFuelLogIDs...)
		}
		results[i] = result
		taskIDs = append(taskIDs, t.ID)
		if t.AttachmentID != nil {
			fileIDs = append(fileIDs, *t.AttachmentID)
		}
	}
	files, err := attachmentsByID(c, fileIDs)
	if err != nil {
		return nil, err
	}
	fuel, err := fuelEntries(c, fuelIDs)
	if err != nil {
		return nil, err
	}
	var wanted []string
	for _, r := range results {
		if r != nil {
			wanted = append(wanted, r.entryIDs(fuel)...)
		}
	}
	entries := map[string]contract.AITaskCost{}
	if len(wanted) > 0 {
		rows, err := db.Query[contract.AITaskCost](c.DB, aiTaskCostSQL+" FROM cost_entries e WHERE e.id IN (?)",
			db.In(distinct(wanted)))
		if err != nil {
			return nil, err
		}
		entries = byID(rows, func(e contract.AITaskCost) string { return e.ID })
	}
	booked := map[string][]contract.AITaskCost{}
	if len(taskIDs) > 0 {
		rows, err := db.Query[struct {
			contract.AITaskCost
			TaskID string
		}](c.DB, aiTaskCostSQL+", e.ai_task_id FROM cost_entries e WHERE e.ai_task_id IN (?) ORDER BY e.created_at, e.rowid",
			db.In(taskIDs))
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			booked[r.TaskID] = append(booked[r.TaskID], r.AITaskCost)
		}
	}

	out := make([]contract.AITask, len(tasks))
	for i, t := range tasks {
		w := wire[contract.AITask](t, "Attachment", "Fuel", "Claim", "BookedSoFar", "Result")
		if t.AttachmentID != nil {
			if file, ok := files[*t.AttachmentID]; ok {
				w.Attachment = ptr(wireAttachment(file))
			}
		}
		w.Fuel = schema.Opt[contract.AITaskFuel]{Set: true}
		if t.Odometer != nil && t.FuelDate != nil {
			// The vehicle's unit as it is now (it relabels the readings), else the one of the day of the upload.
			unit := or(t.VehicleUnit, or(t.OdometerUnit, contract.OdometerUnitKm))
			w.Fuel = some(contract.AITaskFuel{Odometer: *t.Odometer, OdometerUnit: unit,
				FullTank: or(t.FullTank, true), Date: *t.FuelDate})
		}
		if t.Status == contract.AITaskStatusPending && t.ClaimedByUserID != nil && claimIsActive(t.ClaimedAt, c.Now) {
			w.Claim = &contract.AITaskClaim{ByUserID: *t.ClaimedByUserID, ByName: t.ClaimedByName, At: *t.ClaimedAt,
				ExpiresAt: *t.ClaimedAt + contract.AITaskClaimMinutes*60_000}
		}
		w.BookedSoFar = append([]contract.AITaskCost{}, booked[t.ID]...)
		if r := results[i]; r != nil {
			costs := []contract.AITaskCost{}
			for _, id := range r.entryIDs(fuel) {
				if e, ok := entries[id]; ok {
					costs = append(costs, e)
				}
			}
			w.Result = &contract.AITaskResult{CreatedCostIDs: r.CreatedCostIDs, CreatedFuelLogIDs: r.CreatedFuelLogIDs,
				Note: r.Note, Costs: costs}
		}
		out[i] = w
	}
	return out, nil
}

func wireAITaskOf(c *app.Ctx, t aiTask) (contract.AITask, error) {
	out, err := wireAITasks(c, []aiTask{t})
	if err != nil {
		return contract.AITask{}, err
	}
	return out[0], nil
}

func GetAITask(c *app.Ctx, id string) (contract.AITask, error) {
	t, err := findAITask(c, id)
	if err != nil {
		return contract.AITask{}, err
	}
	return wireAITaskOf(c, t)
}

type aiTaskCursor struct {
	T int64 `json:"t"`
	R int64 `json:"r"`
}

func aiTaskFilter(status, kind *string) db.Filter {
	var f db.Filter
	if status != nil {
		f.Add("t.status = ?", *status)
	}
	if kind != nil {
		f.Add("t.kind = ?", *kind)
	}
	return f
}

// ListAITasks is the queue, newest first; every member sees every task.
func ListAITasks(c *app.Ctx, q contract.ListAITasksQuery) (page contract.Page[contract.AITask], err error) {
	f := aiTaskFilter(q.Status, q.Kind)
	if q.Cursor != nil {
		at, err := app.DecodeCursor[aiTaskCursor](*q.Cursor)
		if err != nil {
			return page, err
		}
		f.Add("(t.created_at, t.rowid) < (?, ?)", at.T, at.R)
	}
	tasks, err := queryAITasks(c, f.Where()+" ORDER BY t.created_at DESC, t.rowid DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return page, err
	}
	tasks, next := app.PageOf(tasks, q.Limit, func(t aiTask) any { return aiTaskCursor{int64(t.CreatedAt), t.Rowid} })
	items, err := wireAITasks(c, tasks)
	return contract.Page[contract.AITask]{Items: items, NextCursor: next}, err
}

// CountAITasks counts with the filters of the list, without reading a task.
func CountAITasks(c *app.Ctx, status, kind *string) (int64, error) {
	f := aiTaskFilter(status, kind)
	return db.Value[int64](c.DB, "SELECT count(*) FROM ai_tasks t "+f.Where(), f.Args...)
}

// aiTaskDigest is what an idempotency key stands for: the kind, the hints and the bytes uploaded (the note does not
// count), and for a fuel receipt what was said about the fill, as sent.
func aiTaskDigest(in contract.CreateAITaskRequest) (string, error) {
	parts := []any{in.Kind, in.BookID, in.AssetID, fmt.Sprintf("%x", sha256.Sum256(in.File.Bytes))}
	if in.Kind == contract.AITaskKindFuelReceipt {
		parts = append(parts, in.Odometer, or(in.FullTank, true), in.FuelDate)
	}
	text, err := json.Marshal(parts)
	return fmt.Sprintf("%x", sha256.Sum256(text)), err
}

// assertFieldsOfKind is what a request of this kind has to carry and what it must not; nothing is looked up.
func assertFieldsOfKind(in contract.CreateAITaskRequest) error {
	if in.Kind != contract.AITaskKindFuelReceipt {
		for _, f := range []struct {
			name  string
			given bool
		}{{"odometer", in.Odometer != nil}, {"fullTank", in.FullTank != nil}, {"fuelDate", in.FuelDate != nil}} {
			if f.given {
				return app.InvalidField(f.name, "Only a fuel receipt has this field")
			}
		}
		return nil
	}
	if in.AssetID == nil {
		return app.InvalidField("assetId", "A fuel receipt needs its vehicle")
	}
	if in.Odometer == nil {
		return app.InvalidField("odometer", "A fuel receipt needs the odometer reading")
	}
	return nil
}

// aiTaskColumns checks the hints of a new task and, for a fuel receipt, what the fill will be checked for: the device is
// a vehicle, the date is not in the future and the reading fits the ones around that date (nothing is recorded now).
func aiTaskColumns(c *app.Ctx, in contract.CreateAITaskRequest) (db.Set, error) {
	if in.BookID != nil {
		if _, err := requireOpenCostBook(c, *in.BookID, "bookId"); err != nil {
			return nil, err
		}
	}
	set := db.Set{"kind": in.Kind, "note": filled(in.Note.V), "book_id": in.BookID, "asset_id": in.AssetID}
	if in.AssetID == nil {
		return set, nil
	}
	kind, err := db.QueryOne[string](c.DB, "SELECT kind FROM assets WHERE id = ?", *in.AssetID)
	switch {
	case err != nil:
		return nil, err
	case kind == nil:
		return nil, app.InvalidField("assetId", "Asset does not exist")
	case in.Kind != contract.AITaskKindFuelReceipt:
		return set, nil
	case *kind != kindVehicle:
		return nil, app.InvalidField("assetId", "Only vehicles have a fuel log")
	}
	date := or(in.FuelDate, c.Today)
	if date > c.Today {
		return nil, app.InvalidField("fuelDate", "Must not be in the future")
	}
	if err := assertReadingInOrder(c, *in.AssetID, date, *in.Odometer, "odometer", nil); err != nil {
		return nil, err
	}
	unit, err := odometerUnitOf(c, *in.AssetID)
	set["odometer"], set["odometer_unit"] = *in.Odometer, unit
	set["full_tank"], set["fuel_date"] = or(in.FullTank, true), date
	return set, err
}

// createAITask puts a file in the queue. The fields are checked first, then the file is stored, and the task and its
// attachment are written in one transaction, so there is never a task without its file.
func createAITask(c *app.Ctx, in contract.CreateAITaskRequest, userID string) (contract.AITask, error) {
	var none contract.AITask
	if err := assertFieldsOfKind(in); err != nil {
		return none, err
	}
	set, err := aiTaskColumns(c, in)
	if err != nil {
		return none, err
	}
	file := NewAttachment{Bytes: in.File.Bytes, Filename: in.File.Name, DeclaredMime: in.File.Type, OwnerType: "ai_task",
		OwnerID: db.NewID(), UploadedBy: &userID}
	stored, err := storeAttachmentFile(file)
	if err != nil {
		return none, err
	}
	set["id"], set["created_by_user_id"], set["created_at"] = file.OwnerID, userID, c.Instant()
	if in.IdempotencyKey != nil {
		if set["idempotency_digest"], err = aiTaskDigest(in); err != nil {
			return none, err
		}
		set["idempotency_key"] = *in.IdempotencyKey
	}
	err = c.Tx(func() error {
		attachment, err := insertAttachment(c, stored, file)
		if err != nil {
			return err
		}
		set["attachment_id"] = attachment.ID
		_, err = db.Insert[row.AITask](c.DB, set)
		return err
	})
	if err != nil {
		return none, err
	}
	return GetAITask(c, file.OwnerID)
}

// RecordAITask is createAITask for an upload that may be sent twice. With an idempotency key the person's earlier task
// with that key is returned (replayed, whatever became of it since) and nothing is stored or queued; the same key for a
// different receipt is a 409. Once the task is deleted its key is free again.
func RecordAITask(c *app.Ctx, in contract.CreateAITaskRequest, userID string) (task contract.AITask, replayed bool, err error) {
	// Before the replay, so a field of the wrong kind is a 400 whatever the key has seen. What depends on the household's
	// state is looked at only for a new task: a retry after the fill was booked is a replay.
	if err = assertFieldsOfKind(in); err != nil {
		return task, false, err
	}
	replay := func() (bool, error) {
		if in.IdempotencyKey == nil {
			return false, nil
		}
		found, err := queryAITasks(c, "WHERE t.created_by_user_id = ? AND t.idempotency_key = ?", userID, *in.IdempotencyKey)
		if err != nil || len(found) == 0 {
			return false, err
		}
		digest, err := aiTaskDigest(in)
		if err != nil {
			return false, err
		}
		if or(found[0].IdempotencyDigest, "") != digest {
			return false, costConflict(contract.CostConflictCodeIdempotencyKeyReused,
				"This idempotency key was used for another receipt", nil)
		}
		task, err = wireAITaskOf(c, found[0])
		return err == nil, err
	}
	if replayed, err = replay(); replayed || err != nil {
		return task, replayed, err
	}
	task, err = createAITask(c, in, userID)
	if in.IdempotencyKey != nil && db.IsUnique(err) {
		if raced, again := replay(); raced || again != nil {
			return task, raced, again
		}
	}
	return task, false, err
}

func sameIDs(a, b []string) bool {
	a, b = slices.Clone(a), slices.Clone(b)
	slices.Sort(a)
	slices.Sort(b)
	return slices.Equal(a, b)
}

// aiTaskEntry is what completing a task has to know of a cost entry it names.
type aiTaskEntry struct {
	ID         string
	AITaskID   *string
	CreatedAt  dates.Instant
	ReviewedAt *dates.Instant
}

type aiTaskFill struct {
	ID          string
	CreatedAt   dates.Instant
	CostEntryID *string
}

// completeAITask closes a pending task as done with the entries it produced. Every cost entry named (and the one each
// named fuel log entry booked) has to be the task's result: booked for this task or created since it was queued. What
// was not flagged for review yet is flagged now, the file moves to the first entry as its receipt and the others get a
// copy. Completing a done task with the same entries changes nothing; with other entries, or a dismissed task, it is a
// 409. It is called in a transaction, so two callers cannot both find the task pending.
func completeAITask(c *app.Ctx, task aiTask, in contract.CompleteAITaskRequest, via string, userID *string) error {
	costIDs, fuelIDs := distinct(in.CreatedCostIDs), distinct(in.CreatedFuelLogIDs)
	switch task.Status {
	case contract.AITaskStatusDismissed:
		return app.Conflict("This task was dismissed; upload the receipt again").With(map[string]any{"status": task.Status})
	case contract.AITaskStatusDone:
		recorded, err := task.result()
		if err != nil || (sameIDs(recorded.CreatedCostIDs, costIDs) && sameIDs(recorded.CreatedFuelLogIDs, fuelIDs)) {
			return err
		}
		return app.Conflict("This task is done already, with other entries").With(map[string]any{
			"status": task.Status, "createdCostIds": recorded.CreatedCostIDs, "createdFuelLogIds": recorded.CreatedFuelLogIDs,
		})
	}

	read := func(ids []string) (map[string]aiTaskEntry, error) {
		if len(ids) == 0 {
			return map[string]aiTaskEntry{}, nil
		}
		rows, err := db.Query[aiTaskEntry](c.DB,
			"SELECT id, ai_task_id, created_at, reviewed_at FROM cost_entries WHERE id IN (?)", db.In(ids))
		return byID(rows, func(e aiTaskEntry) string { return e.ID }), err
	}
	unknown := func(field, what string, ids []string, known func(string) bool) error {
		missing := slices.DeleteFunc(slices.Clone(ids), known)
		if len(missing) == 0 {
			return nil
		}
		return app.InvalidField(field, "Unknown "+what+": "+strings.Join(missing, ", "))
	}
	named, err := read(costIDs)
	if err != nil {
		return err
	}
	err = unknown("createdCostIds", "cost entries", costIDs, func(id string) bool { _, ok := named[id]; return ok })
	if err != nil {
		return err
	}
	fills := map[string]aiTaskFill{}
	if len(fuelIDs) > 0 {
		rows, err := db.Query[aiTaskFill](c.DB,
			"SELECT id, created_at, cost_entry_id FROM fuel_logs WHERE id IN (?)", db.In(fuelIDs))
		if err != nil {
			return err
		}
		fills = byID(rows, func(f aiTaskFill) string { return f.ID })
	}
	err = unknown("createdFuelLogIds", "fuel log entries", fuelIDs, func(id string) bool { _, ok := fills[id]; return ok })
	if err != nil {
		return err
	}
	targets := slices.Clone(costIDs)
	for _, id := range fuelIDs {
		if entry := fills[id].CostEntryID; entry != nil {
			targets = append(targets, *entry)
		}
	}
	targets = distinct(targets)
	entries, err := read(targets)
	if err != nil {
		return err
	}

	// ownerOf is the task an entry was booked for, "" for none.
	ownerOf := func(id string) string { return or(entries[id].AITaskID, "") }
	refuse := func(field string, ids []string, why string, wrong func(string) bool) error {
		bad := slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !wrong(id) })
		if len(bad) == 0 {
			return nil
		}
		return app.InvalidField(field, why+": "+strings.Join(bad, ", "))
	}
	err = refuse("createdCostIds", costIDs, "Cost entries that were booked for another receipt task", func(id string) bool {
		return ownerOf(id) != "" && ownerOf(id) != task.ID
	})
	if err != nil {
		return err
	}
	err = refuse("createdCostIds", costIDs, "Cost entries that existed before this task was queued, so they cannot be "+
		"what this receipt became (a payment booked twice? check list_costs and dismiss the task if it was booked already; "+
		"book what is missing with receiptTaskId)", func(id string) bool {
		e, ok := entries[id]
		return ok && e.AITaskID == nil && e.CreatedAt < task.CreatedAt
	})
	if err != nil {
		return err
	}
	// A fill is the task's when its cost entry was booked for the task, else when it was made after the task was queued.
	err = refuse("createdFuelLogIds", fuelIDs, "Fuel log entries that were made before this task was queued, or booked "+
		"for another receipt task, so they cannot be what this receipt became", func(id string) bool {
		if owner := ownerOf(or(fills[id].CostEntryID, "")); owner != "" {
			return owner != task.ID
		}
		return fills[id].CreatedAt < task.CreatedAt
	})
	if err != nil {
		return err
	}

	// Booked for this task they were flagged then, and a review since is a person's work; the others are flagged now.
	toFlag := slices.DeleteFunc(slices.Clone(targets), func(id string) bool {
		e, ok := entries[id]
		return !ok || ownerOf(id) == task.ID || e.ReviewedAt != nil
	})
	if err := flagCostsForReview(c, toFlag); err != nil {
		return err
	}
	if task.AttachmentID != nil && len(targets) > 0 {
		file, err := findAttachment(c, *task.AttachmentID)
		if err != nil {
			return err
		}
		if file != nil && file.OwnerType == "ai_task" && file.OwnerID == task.ID {
			if err := moveAttachment(c, file.ID, "cost", targets[0]); err != nil {
				return err
			}
			for _, target := range targets[1:] {
				if _, err := copyAttachment(c, *file, "cost", target); err != nil {
					return err
				}
			}
		}
	}
	_, err = db.Update[row.AITask](c.DB, db.Set{
		"status":       contract.AITaskStatusDone,
		"result_json":  aiTaskResult{costIDs, fuelIDs, filled(in.Note.V)},
		"completed_at": c.Instant(), "completed_via": via, "completed_by_user_id": userID,
	}, "WHERE id = ? AND status = ?", task.ID, contract.AITaskStatusPending)
	return err
}

// dismissAITask closes a pending task without booking anything. The file stays with the task. Dismissing a dismissed
// task changes nothing (the first reason stays); a done task is a 409.
func dismissAITask(c *app.Ctx, task aiTask, reason *string, via string, userID *string) error {
	switch task.Status {
	case contract.AITaskStatusDismissed:
		return nil
	case contract.AITaskStatusDone:
		return app.Conflict("This task is done already").With(map[string]any{"status": task.Status})
	}
	_, err := db.Update[row.AITask](c.DB, db.Set{
		"status": contract.AITaskStatusDismissed, "dismiss_reason": filled(reason),
		"completed_at": c.Instant(), "completed_via": via, "completed_by_user_id": userID,
	}, "WHERE id = ? AND status = ?", task.ID, contract.AITaskStatusPending)
	return err
}

// CompleteAITask is completeAITask, then the uploader's notification if this call is the one that closed the task.
func CompleteAITask(ctx context.Context, c *app.Ctx, id string, in contract.CompleteAITaskRequest, via string,
	userID *string) (contract.AITask, error) {
	return closeAITask(ctx, c, id, func(t aiTask) error { return completeAITask(c, t, in, via, userID) })
}

// DismissAITask is dismissAITask, then the uploader's notification if this call is the one that closed the task.
func DismissAITask(ctx context.Context, c *app.Ctx, id string, in contract.DismissAITaskRequest, via string,
	userID *string) (contract.AITask, error) {
	return closeAITask(ctx, c, id, func(t aiTask) error { return dismissAITask(c, t, in.Reason.V, via, userID) })
}

func closeAITask(ctx context.Context, c *app.Ctx, id string, end func(aiTask) error) (contract.AITask, error) {
	var out contract.AITask
	var closed bool
	var after aiTask
	err := c.Tx(func() error {
		before, err := findAITask(c, id)
		if err != nil {
			return err
		}
		if err := end(before); err != nil {
			return err
		}
		if after, err = findAITask(c, id); err != nil {
			return err
		}
		closed = before.Status == contract.AITaskStatusPending
		out, err = wireAITaskOf(c, after)
		return err
	})
	if err == nil && closed {
		// The task is closed by now, so a failure here is logged and nothing else.
		if failed := notifyUploader(ctx, c, after, out); failed != nil {
			logs.Error("ai_tasks.notification_failed", failed)
		}
	}
	return out, err
}

const receiptsURL = "/costs/receipts"

// receiptMessage says what became of a task: the title key, its parameters and where it leads.
func receiptMessage(c *app.Ctx, t aiTask, done contract.AITask) (string, map[string]any, string, error) {
	if t.Status == contract.AITaskStatusDismissed {
		date := config.Today(int64(t.CreatedAt))
		if reason := filled(t.DismissReason); reason != nil {
			return contract.NotificationTitleKeyNotificationReceiptDismissedReason,
				map[string]any{"date": date, "reason": *reason}, receiptsURL, nil
		}
		return contract.NotificationTitleKeyNotificationReceiptDismissed, map[string]any{"date": date}, receiptsURL, nil
	}
	// What a done task was booked as: its cost entries, then its free fills, which have none.
	var titles []string
	url := receiptsURL
	if done.Result != nil {
		for i, cost := range done.Result.Costs {
			titles = append(titles, cost.Title)
			if i == 0 {
				url = "/costs/" + cost.ID
			}
		}
		if ids := done.Result.CreatedFuelLogIDs; len(ids) > 0 {
			free, err := db.Query[struct {
				Unit    string
				Station *string
			}](c.DB, "SELECT unit, station FROM fuel_logs WHERE id IN (?) AND cost_entry_id IS NULL", db.In(ids))
			if err != nil {
				return "", nil, "", err
			}
			for _, fill := range free {
				titles = append(titles, fuelCostTitle(fill.Unit, fill.Station))
			}
		}
	}
	title := ""
	if len(titles) > 0 {
		title = titles[0]
	}
	if len(titles) > 1 {
		return contract.NotificationTitleKeyNotificationReceiptBookedMore,
			map[string]any{"title": title, "more": len(titles) - 1}, receiptsURL, nil
	}
	return contract.NotificationTitleKeyNotificationReceiptBooked, map[string]any{"title": title}, url, nil
}

// notifyUploader tells the uploader, and only them, that their receipt left the queue, unless they closed it by hand.
// Once per task and outcome.
func notifyUploader(ctx context.Context, c *app.Ctx, t aiTask, wired contract.AITask) error {
	uploader := t.CreatedByUserID
	if uploader == nil {
		return nil
	}
	// A person closing their own receipt in the web app or the mobile app saw it happen.
	via := or(t.CompletedVia, "")
	if or(t.CompletedByUserID, "") == *uploader && (via == "session" || via == contract.TokenKindMobile) {
		return nil
	}
	to, err := db.QueryOne[Recipient](c.DB, "SELECT id, locale FROM users WHERE id = ?", *uploader)
	if err != nil || to == nil {
		return err
	}
	key, params, url, err := receiptMessage(c, t, wired)
	if err != nil {
		return err
	}
	_, err = notifyPerson(ctx, c, NewNotification{
		Kind: contract.NotificationKindReceipt, DedupeKey: "receipt:" + t.ID + ":" + t.Status + ":" + to.ID,
		TitleKey: key, Params: params, URL: &url,
	}, *to)
	return err
}

// ClaimAITask marks a pending task as being worked on by the caller and answers it, with the holder of the lease whoever
// that is. A task that is done or dismissed is answered as it is.
func ClaimAITask(c *app.Ctx, id, userID string) (out contract.AITask, err error) {
	err = c.Tx(func() error {
		if _, err := findAITask(c, id); err != nil {
			return err
		}
		if err := takeLease(c, id, &userID); err != nil {
			return err
		}
		out, err = GetAITask(c, id)
		return err
	})
	return out, err
}

// DeleteAITask removes a task, for its uploader or an administrator. The file goes with it while it still belongs to the
// task; one that moved to a cost entry stays there as that entry's receipt.
func DeleteAITask(c *app.Ctx, userID, role, id string) error {
	err := c.Tx(func() error {
		t, err := findAITask(c, id)
		if err != nil {
			return err
		}
		if or(t.CreatedByUserID, "") != userID && role != contract.UserRoleAdmin {
			return app.Forbidden("Only the uploader or an administrator may delete a task")
		}
		_, err = db.Delete[row.AITask](c.DB, "WHERE id = ?", id)
		return err
	})
	if err != nil {
		return err
	}
	return removeOwnedAttachments(c, "ai_task", id)
}

// AITaskPreview is the task's file as an assistant reads it: an image of a size it can take in, a PDF as stored.
func AITaskPreview(c *app.Ctx, id string) (FilePreview, error) {
	t, err := findAITask(c, id)
	if err != nil {
		return FilePreview{}, err
	}
	var file *row.Attachment
	if t.AttachmentID != nil {
		if file, err = findAttachment(c, *t.AttachmentID); err != nil {
			return FilePreview{}, err
		}
	}
	if file == nil {
		return FilePreview{}, app.NotFound("File")
	}
	path, err := attachmentPath(*file, "content")
	if err != nil {
		return FilePreview{}, err
	}
	if path == "" {
		logs.Failed("ai_tasks.file_missing", "id", file.ID)
		return FilePreview{}, app.NotFound("File")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return FilePreview{}, err
	}
	if file.Mime == "application/pdf" {
		return FilePreview{Bytes: data, Mime: file.Mime, Filename: file.Filename, ETag: `"` + file.Sha256 + `"`}, nil
	}
	return previewOfImage(*file, data)
}

// assertTaskOpenForBooking refuses a receipt task that no longer takes a cost entry: it has to exist and still wait for
// its result, so nothing is booked for a task somebody else closed in the meantime.
func assertTaskOpenForBooking(c *app.Ctx, taskID string) error {
	status, err := db.QueryOne[string](c.DB, "SELECT status FROM ai_tasks WHERE id = ?", taskID)
	switch {
	case err != nil:
		return err
	case status == nil:
		return app.InvalidField("receiptTaskId", "Receipt task does not exist")
	case *status != contract.AITaskStatusPending:
		return costConflict(contract.CostConflictCodeReceiptTaskClosed, "This receipt task is not waiting any more",
			map[string]any{"status": *status})
	}
	return nil
}

// takeLease marks a pending task as being worked on by the user from now on. Their own lease is renewed and a lapsed one
// is taken; one that somebody else holds is left alone (a warning for the next client, never a lock). A lease is not a
// change of the task, so updated_at stays.
func takeLease(c *app.Ctx, taskID string, userID *string) error {
	if userID == nil {
		return nil
	}
	return c.Tx(func() error {
		task, err := db.Get[row.AITask](c.DB, taskID)
		if err != nil || task == nil || task.Status != contract.AITaskStatusPending {
			return err
		}
		if claimIsActive(task.ClaimedAt, c.Now) && or(task.ClaimedByUserID, "") != *userID {
			return nil
		}
		_, err = c.DB.Exec("UPDATE ai_tasks SET claimed_by_user_id = ?, claimed_at = ? WHERE id = ? AND status = ?",
			*userID, c.Instant(), taskID, contract.AITaskStatusPending)
		return err
	})
}
