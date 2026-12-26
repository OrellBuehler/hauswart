package core

import (
	"cmp"
	"encoding/json/v2"
	"reflect"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

type appointmentRecord struct {
	row.Appointment
	TaskTitle, AssetName, ContactName *string
	CommentCount                      int64
}

func queryAppointments(c *app.Ctx, rest string, args ...any) ([]appointmentRecord, error) {
	found, err := db.Query[appointmentRecord](c.DB, "SELECT "+row.AppointmentTable.Cols("a")+", t.title, s.name, k.name, "+
		commentCount(contract.CommentEntityTypeAppointment, "a.id")+` FROM appointments a
		LEFT JOIN tasks t ON t.id = a.task_id LEFT JOIN assets s ON s.id = a.asset_id LEFT JOIN contacts k ON k.id = a.contact_id `+rest,
		args...)
	for i := range found {
		// The occurrence belongs to the task: once the task is gone it means nothing.
		if found[i].TaskID == nil {
			found[i].OccurrenceKey = nil
		}
	}
	return found, err
}

func findAppointment(c *app.Ctx, id string) (appointmentRecord, error) {
	found, err := queryAppointments(c, "WHERE a.id = ?", id)
	if err != nil || len(found) == 0 {
		return appointmentRecord{}, orNotFound(err, "Appointment")
	}
	return found[0], nil
}

func wireAppointment(r appointmentRecord) contract.Appointment {
	return wire[contract.Appointment](r, "NotesHTML")
}

// detailedAppointment is an appointment as the answers for one carry it.
func detailedAppointment(r appointmentRecord) contract.Appointment {
	out := wireAppointment(r)
	out.NotesHTML = noteHTML(out.Notes)
	return out
}

// appointmentWhen is the span of an appointment; an all-day one ends the day after its last day.
func appointmentWhen(a row.Appointment) ItemWhen {
	if a.AllDay {
		return ItemWhen{AllDay: true, StartDate: *a.StartDate, EndDate: dates.AddDays(*a.EndDate, 1)}
	}
	return ItemWhen{StartsAt: int64(*a.StartsAt), EndsAt: int64(*a.EndsAt)}
}

// appointmentSpan is the first instant of an appointment and the first after it; false for a stored date that has
// none (no request can write one).
func appointmentSpan(a row.Appointment, zone string) (start, end int64, ok bool) {
	if !a.AllDay {
		return int64(*a.StartsAt), int64(*a.EndsAt), true
	}
	if !dates.IsValid(*a.StartDate) || !dates.IsValid(*a.EndDate) || *a.EndDate >= "9999-12-31" {
		return 0, 0, false
	}
	return dates.ZonedInstant(*a.StartDate, "00:00", zone), dates.ZonedInstant(dates.AddDays(*a.EndDate, 1), "00:00", zone), true
}

// ListAppointments is soonest first (an all-day appointment counts from midnight of its first day in the household
// zone), then the longer one, title and id. `from`/`to` are days in the household zone: a timed appointment is in the
// range when it overlaps one of them.
func ListAppointments(c *app.Ctx, q contract.ListAppointmentsQuery) (contract.Page[contract.Appointment], error) {
	zone := config.TimeZone()
	var f db.Filter
	if s := filled(q.Status); s != nil {
		f.Add("a.status = ?", *s)
	}
	if s := filled(q.AssetID); s != nil {
		f.Add("a.asset_id = ?", *s)
	}
	if s := filled(q.TaskID); s != nil {
		f.Add("a.task_id = ?", *s)
	}
	if s := filled(q.ContactID); s != nil {
		f.Add("a.contact_id = ?", *s)
	}
	if from := filled(q.From); from != nil {
		f.Add("a.all_day AND a.end_date >= ? OR NOT a.all_day AND a.ends_at > ?", *from, dates.ZonedInstant(*from, "00:00", zone))
	}
	if to := filled(q.To); to != nil {
		f.Add("a.all_day AND a.start_date <= ? OR NOT a.all_day AND a.starts_at < ?",
			*to, dates.ZonedInstant(dates.AddDays(*to, 1), "00:00", zone))
	}
	found, err := queryAppointments(c, f.Where(), f.Args...)
	if err != nil {
		return contract.Page[contract.Appointment]{}, err
	}
	type spanned struct {
		record     appointmentRecord
		start, end int64
	}
	listed := make([]spanned, 0, len(found))
	for _, r := range found {
		start, end, ok := appointmentSpan(r.Appointment, zone)
		if !ok {
			logs.Warn("appointments.list_skipped", "appointmentId", r.ID, "name", "RangeError")
			continue
		}
		listed = append(listed, spanned{r, start, end})
	}
	slices.SortFunc(listed, func(a, b spanned) int {
		return cmp.Or(cmp.Compare(a.start, b.start), cmp.Compare(b.end, a.end),
			collate.Compare(a.record.Title, b.record.Title), cmp.Compare(a.record.ID, b.record.ID))
	})
	return paginate(listed, q.Cursor, q.Limit, func(s spanned) contract.Appointment { return wireAppointment(s.record) })
}

func GetAppointment(c *app.Ctx, id string) (contract.Appointment, error) {
	r, err := findAppointment(c, id)
	if err != nil {
		return contract.Appointment{}, err
	}
	return detailedAppointment(r), nil
}

// pinnableOccurrence is the key to keep as "the occurrence an appointment is for": nil when the task shows none (the
// engine's placeholders).
func pinnableOccurrence(key *string) *string {
	if key == nil || *key == "none" || *key == "s:none" {
		return nil
	}
	return key
}

// shownOccurrence is the occurrence a task shows now, to pin on an appointment that gets the task: completing the
// appointment then settles exactly that one, however the task moves on.
func shownOccurrence(c *app.Ctx, taskID string) (*string, error) {
	key, err := db.QueryOne[string](c.DB, "SELECT occurrence_key FROM task_state WHERE task_id = ?", taskID)
	return pinnableOccurrence(key), err
}

func referAppointment(c *app.Ctx, taskID, assetID, contactID *string) error {
	if err := refer[row.Task](c, taskID, "taskId", "Task does not exist"); err != nil {
		return err
	}
	if err := refer[row.Asset](c, assetID, "assetId", "Asset does not exist"); err != nil {
		return err
	}
	return refer[row.Contact](c, contactID, "contactId", "Contact does not exist")
}

// spanFields are the fields of a request that say when an appointment takes place.
type spanFields struct {
	StartsAt, EndsAt   *dates.Instant
	StartDate, EndDate *string
}

func (f spanFields) timed() bool { return f.StartsAt != nil || f.EndsAt != nil }
func (f spanFields) dated() bool { return f.StartDate != nil || f.EndDate != nil }

// freshSpan sets a whole span from the fields of one kind; the end defaults to an hour later or the same day.
func freshSpan(a *row.Appointment, allDay bool, f spanFields) error {
	a.AllDay, a.StartsAt, a.EndsAt, a.StartDate, a.EndDate = allDay, nil, nil, nil, nil
	switch {
	case allDay && f.timed():
		return app.InvalidField("startsAt", "Not allowed for an all-day appointment.")
	case allDay && f.StartDate == nil:
		return app.InvalidField("startDate", "Required for an all-day appointment.")
	case allDay:
		a.StartDate, a.EndDate = f.StartDate, cmp.Or(f.EndDate, f.StartDate)
	case f.dated():
		return app.InvalidField("startDate", "Only for an all-day appointment: set allDay to true.")
	case f.StartsAt == nil:
		return app.InvalidField("startsAt", "Required for a timed appointment.")
	default:
		a.StartsAt, a.EndsAt = f.StartsAt, f.EndsAt
		if a.EndsAt == nil {
			a.EndsAt = ptr(*f.StartsAt + dates.Instant(contract.DefaultAppointmentMinutes*60_000))
		}
	}
	return nil
}

// patchSpan: the fields given replace those of the stored kind; another kind starts afresh.
func patchSpan(a *row.Appointment, allDay bool, f spanFields) error {
	switch {
	case allDay != a.AllDay:
		return freshSpan(a, allDay, f)
	case allDay && f.timed():
		return app.InvalidField("startsAt",
			"Not allowed for an all-day appointment: set allDay to false to make it a timed one.")
	case allDay:
		a.StartDate, a.EndDate = cmp.Or(f.StartDate, a.StartDate), cmp.Or(f.EndDate, a.EndDate)
	case f.dated():
		return app.InvalidField("startDate", "Only for an all-day appointment: set allDay to true to make this one.")
	default:
		a.StartsAt, a.EndsAt = cmp.Or(f.StartsAt, a.StartsAt), cmp.Or(f.EndsAt, a.EndsAt)
	}
	return nil
}

func checkSpanOf(a row.Appointment) error {
	var field, message string
	if a.AllDay {
		field, message = contract.AppointmentSpanProblem(true, 0, 0, *a.StartDate, *a.EndDate)
	} else {
		field, message = contract.AppointmentSpanProblem(false, int64(*a.StartsAt), int64(*a.EndsAt), "", "")
	}
	if message != "" {
		return app.InvalidField(field, message)
	}
	return nil
}

func appointmentColumns(a row.Appointment) db.Set {
	return db.Set{
		"title": a.Title, "notes": a.Notes, "location": a.Location, "all_day": a.AllDay, "starts_at": a.StartsAt,
		"ends_at": a.EndsAt, "start_date": a.StartDate, "end_date": a.EndDate, "task_id": a.TaskID,
		"occurrence_key": a.OccurrenceKey, "asset_id": a.AssetID, "contact_id": a.ContactID, "status": a.Status,
		"updated_at": a.UpdatedAt,
	}
}

func CreateAppointment(c *app.Ctx, in contract.CreateAppointmentRequest) (contract.Appointment, error) {
	r, err := createAppointment(c, in, c.UserID())
	if err != nil {
		return contract.Appointment{}, err
	}
	return detailedAppointment(r), nil
}

// createAppointment: always planned; the asset defaults to that of the task.
func createAppointment(c *app.Ctx, in contract.CreateAppointmentRequest, createdBy *string) (out appointmentRecord, err error) {
	err = c.Tx(func() error {
		if err := referAppointment(c, in.TaskID.V, in.AssetID.V, in.ContactID.V); err != nil {
			return err
		}
		a := row.Appointment{
			Title: in.Title, Notes: in.Notes.V, Location: in.Location.V, TaskID: in.TaskID.V, AssetID: in.AssetID.V,
			ContactID: in.ContactID.V, Status: contract.AppointmentStatusPlanned, UpdatedAt: c.Instant(),
		}
		if err := freshSpan(&a, in.AllDay, spanFields{in.StartsAt, in.EndsAt, in.StartDate, in.EndDate}); err != nil {
			return err
		}
		if err := checkSpanOf(a); err != nil {
			return err
		}
		if in.OccurrenceKey.V != nil && a.TaskID == nil {
			return app.InvalidField("occurrenceKey", "Needs a taskId.")
		}
		if a.TaskID != nil {
			if a.OccurrenceKey = pinnableOccurrence(in.OccurrenceKey.V); a.OccurrenceKey == nil {
				if a.OccurrenceKey, err = shownOccurrence(c, *a.TaskID); err != nil {
					return err
				}
			}
			if !in.AssetID.Set {
				task, err := db.Get[row.Task](c.DB, *a.TaskID)
				if err != nil {
					return err
				}
				if task != nil {
					a.AssetID = task.AssetID
				}
			}
		}
		set := appointmentColumns(a)
		set["created_by_user_id"], set["created_at"] = createdBy, c.Instant()
		inserted, err := db.Insert[row.Appointment](c.DB, set)
		if err != nil {
			return err
		}
		out, err = findAppointment(c, inserted.ID)
		return err
	})
	return out, err
}

func UpdateAppointment(c *app.Ctx, id string, patch contract.UpdateAppointmentRequest) (contract.Appointment, error) {
	r, err := updateAppointment(c, id, patch)
	if err != nil {
		return contract.Appointment{}, err
	}
	return detailedAppointment(r), nil
}

// updateAppointment changes what is given; the whole stays valid or nothing is written. A change that alters nothing
// leaves updatedAt alone (a calendar sync compares it).
func updateAppointment(c *app.Ctx, id string, patch contract.UpdateAppointmentRequest) (out appointmentRecord, err error) {
	err = c.Tx(func() error {
		current, err := findAppointment(c, id)
		if err != nil {
			return err
		}
		if err := referAppointment(c, patch.TaskID.V, patch.AssetID.V, patch.ContactID.V); err != nil {
			return err
		}
		next := current.Appointment
		if err := patchSpan(&next, or(patch.AllDay, next.AllDay),
			spanFields{patch.StartsAt, patch.EndsAt, patch.StartDate, patch.EndDate}); err != nil {
			return err
		}
		if err := checkSpanOf(next); err != nil {
			return err
		}
		next.TaskID = patch.TaskID.Or(next.TaskID)
		switch {
		case next.TaskID == nil:
			if patch.OccurrenceKey.V != nil {
				return app.InvalidField("occurrenceKey", "Needs a taskId.")
			}
			next.OccurrenceKey = nil
		case patch.TaskID.Set && !same(next.TaskID, current.TaskID):
			// A new task: the occurrence it shows now, unless the request names one.
			if next.OccurrenceKey = pinnableOccurrence(patch.OccurrenceKey.V); next.OccurrenceKey == nil {
				if next.OccurrenceKey, err = shownOccurrence(c, *next.TaskID); err != nil {
					return err
				}
			}
		case patch.OccurrenceKey.Set:
			// Null here unpins on purpose (see CompleteAppointment).
			next.OccurrenceKey = pinnableOccurrence(patch.OccurrenceKey.V)
		}
		next.Title, next.Status = or(patch.Title, next.Title), or(patch.Status, next.Status)
		next.Notes, next.Location = patch.Notes.Or(next.Notes), patch.Location.Or(next.Location)
		next.AssetID, next.ContactID = patch.AssetID.Or(next.AssetID), patch.ContactID.Or(next.ContactID)
		if reflect.DeepEqual(next, current.Appointment) {
			out = current
			return nil
		}
		next.UpdatedAt = c.Instant()
		if _, err := db.Update[row.Appointment](c.DB, appointmentColumns(next), "WHERE id = ?", id); err != nil {
			return err
		}
		out, err = findAppointment(c, id)
		return err
	})
	return out, err
}

// DeleteAppointment removes the appointment with its attachments. Cancel it to keep it.
func DeleteAppointment(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		if err := deleteByID[row.Appointment](c, id, "Appointment"); err != nil {
			return err
		}
		return removeOwnedAttachments(c, contract.AttachmentOwnerTypeAppointment, id)
	})
}

// appointmentKeySlot is the completion of this appointment that still stands, else the idempotency key the next one is
// made under: `appointment:<id>`, after that one was undone `appointment:<id>:2`, ... since a key is bound to its first
// completion for good.
func appointmentKeySlot(c *app.Ctx, appointmentID, taskID string) (key, standing string, err error) {
	for n := 1; ; n++ {
		key = "appointment:" + appointmentID
		if n > 1 {
			key += ":" + strconv.Itoa(n)
		}
		used, err := db.Find[row.TaskCompletion](c.DB, "WHERE idempotency_key = ?", key)
		if err != nil || used == nil {
			return key, "", err
		}
		// Undone, or made for the task the appointment used to belong to: that key is used up.
		if used.RevokedAt == nil && used.TaskID == taskID {
			return key, used.ID, nil
		}
	}
}

// mayCompleteTask says whether completing the appointment may complete the occurrence the task shows: it may when that
// occurrence is the one the appointment is for and the engine does not report it as handled.
//
// A pinned appointment (the normal case) is for the occurrence the task showed when it got the task; if the task moved
// on, somebody settled it and the one shown is a later cycle. An unpinned one says nothing about what it was for, so it
// settles the occurrence shown only if that is dated and fell due on or before the last day of the appointment.
//
// "Handled" is the engine's verdict, not a lookup of completions with that key: a one-off, warranty or bill task keeps
// its key when it is done, while a task that wants several completions in a period shows the same key until the last.
func mayCompleteTask(a row.Appointment, task contract.Task) bool {
	state := task.State
	if task.ArchivedAt != nil || state == nil {
		return false
	}
	if a.OccurrenceKey != nil {
		if state.OccurrenceKey != *a.OccurrenceKey {
			return false
		}
	} else {
		if pinnableOccurrence(&state.OccurrenceKey) == nil || state.DueDate == nil {
			return false
		}
		var last string
		if a.AllDay {
			last = *a.EndDate
		} else {
			last = dates.LocalDate(config.TimeZone(), int64(*a.EndsAt)-1)
		}
		if *state.DueDate > last {
			return false
		}
	}
	return !slices.ContainsFunc(state.Reasons, func(reason string) bool {
		return reason == contract.DueReasonCompleted || reason == contract.DueReasonSkipped || reason == contract.DueReasonAcknowledged
	})
}

func CompleteAppointment(c *app.Ctx, id string, in contract.CompleteAppointmentRequest) (out contract.CompleteAppointmentResponse, err error) {
	out, err = completeAppointment(c, id, in, func() string { return CompletionSourceFor(c.Principal, nil) })
	if err == nil {
		out.Appointment.NotesHTML = noteHTML(out.Appointment.Notes)
	}
	return out, err
}

// completeAppointment marks the appointment done and, when it belongs to a task, completes the occurrence the
// appointment is for (see mayCompleteTask). Its idempotency key makes a repeated request complete nothing twice.
//
// The task is left alone, and the completion is null, when it is archived or when the occurrence has been settled in the
// meantime. Undoing the task's completion later does not reopen the appointment: it took place either way.
func completeAppointment(c *app.Ctx, id string, in contract.CompleteAppointmentRequest, source func() string) (out contract.CompleteAppointmentResponse, err error) {
	err = c.Tx(func() error {
		r, err := findAppointment(c, id)
		if err != nil {
			return err
		}
		if r.Status == contract.AppointmentStatusCancelled {
			return app.Conflict("A cancelled appointment cannot be completed; set its status to planned first.")
		}
		replayed := true
		if r.TaskID != nil {
			key, standing, err := appointmentKeySlot(c, id, *r.TaskID)
			if err != nil {
				return err
			}
			task, err := GetTask(c, *r.TaskID)
			if err != nil {
				return err
			}
			switch {
			case standing != "":
				completion, err := GetCompletion(c, standing)
				if err != nil {
					return err
				}
				out.Completion = &completion
			case mayCompleteTask(r.Appointment, task):
				completion, _, again, err := CompleteTask(c, *r.TaskID, CompleteInput{
					Kind: contract.CompletionKindDone, Source: source(), UserID: c.UserID(),
					Note: in.Note.V, OccurrenceKey: &task.State.OccurrenceKey, CompletedAt: in.CompletedAt, IdempotencyKey: &key,
				})
				if err != nil {
					return err
				}
				out.Completion, replayed = &completion, again
			}
		}
		wasDone := r.Status == contract.AppointmentStatusDone
		if !wasDone {
			if _, err := db.Update[row.Appointment](c.DB, db.Set{"status": contract.AppointmentStatusDone, "updated_at": c.Instant()},
				"WHERE id = ? AND status = ?", id, contract.AppointmentStatusPlanned); err != nil {
				return err
			}
			if r, err = findAppointment(c, id); err != nil {
				return err
			}
		}
		out.Appointment, out.Replayed = wireAppointment(r), wasDone && replayed
		if r.TaskID != nil {
			// Read after the change: the task shows its next appointment, which this one no longer is.
			task, err := GetTask(c, *r.TaskID)
			if err != nil {
				return err
			}
			out.Task = &task
		}
		return nil
	})
	return out, err
}

// nextAppointmentSQL is a subquery for a select list: the earliest planned appointment of the task whose id column is
// given, as JSON for parseNextAppointment. A date counts as midnight UTC, which only matters for a timed and an all-day
// appointment of one task on neighbouring days.
func nextAppointmentSQL(taskIDColumn string) string {
	return "(SELECT json_object('id', a.id, 'allDay', a.all_day, 'startsAt', a.starts_at, 'startDate', a.start_date)" +
		" FROM appointments a WHERE a.task_id = " + taskIDColumn + " AND a.status = 'planned'" +
		" ORDER BY coalesce(a.starts_at, cast(strftime('%s', a.start_date) AS integer) * 1000), a.id LIMIT 1)"
}

func parseNextAppointment(raw *string) (*contract.NextAppointment, error) {
	if raw == nil {
		return nil, nil
	}
	var stored struct {
		ID        string  `json:"id"`
		AllDay    int64   `json:"allDay"`
		StartsAt  *int64  `json:"startsAt"`
		StartDate *string `json:"startDate"`
	}
	if err := json.Unmarshal([]byte(*raw), &stored); err != nil {
		return nil, err
	}
	next := &contract.NextAppointment{ID: stored.ID, AllDay: stored.AllDay == 1, StartDate: stored.StartDate}
	if stored.StartsAt != nil {
		next.StartsAt = ptr(dates.Instant(*stored.StartsAt))
	}
	return next, nil
}
