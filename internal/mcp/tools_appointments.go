package mcp

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// How far back a planned appointment is still listed by default: as far as the app's upcoming view looks.
const openLookbackDays = 30

func clockTime() kind {
	return str().pattern(`^([01]\d|2[0-3]):[0-5]\d$`, "Expected a time as HH:MM, 24 hours.")
}

func appointmentID() kind { return str().desc("Appointment id, from list_appointments") }

func taskArg() kind  { return str().desc("Task id or title: the task this appointment is for") }
func assetArg() kind { return str().desc("Asset id, name or plate") }
func contactArg() kind {
	return str().desc("Contact id, name or company (who comes, e.g. the technician)")
}

// describeAppointmentTime is "2026-11-03 14:30-15:30", "2026-11-03, all day" or
// "2026-11-03 to 2026-11-05, all day".
func describeAppointmentTime(a contract.Appointment, zone string) string {
	if a.AllDay {
		from, to := deref(a.StartDate), deref(a.EndDate)
		if to == from {
			return from + ", all day"
		}
		return from + " to " + to + ", all day"
	}
	start, end := int64(deref(a.StartsAt)), int64(deref(a.EndsAt))
	day, endDay := dates.LocalDate(zone, start), dates.LocalDate(zone, end)
	out := day + " " + dates.LocalTime(zone, start) + "-"
	if endDay != day {
		out += endDay + " "
	}
	return out + dates.LocalTime(zone, end)
}

func appointmentRow(a contract.Appointment, zone string) row {
	var status any
	if a.Status != "planned" {
		status = a.Status
	}
	return row{
		{"id", a.ID},
		{"title", a.Title},
		{"when", describeAppointmentTime(a, zone)},
		{"location", a.Location},
		{"status", status},
		{"task", a.TaskTitle},
		{"taskId", a.TaskID},
		{"asset", a.AssetName},
		{"contact", a.ContactName},
	}
}

// isOverdue says whether an appointment is planned although its last day (in the household zone) is past.
func isOverdue(a contract.Appointment, today, zone string) bool {
	if a.Status != "planned" {
		return false
	}
	if a.AllDay {
		return deref(a.EndDate) < today
	}
	return dates.LocalDate(zone, int64(deref(a.EndsAt))-1) < today
}

// appointmentRefs sets the ids behind the references that were given.
func (s *session) appointmentRefs(b body, task, asset, contact string) error {
	for _, ref := range []struct {
		key, ref string
		id       func(string) (string, error)
	}{{"taskId", task, s.taskID}, {"assetId", asset, s.assetID}, {"contactId", contact, s.contactID}} {
		if ref.ref == "" {
			continue
		}
		id, err := ref.id(ref.ref)
		if err != nil {
			return err
		}
		b[ref.key] = id
	}
	return nil
}

var listAppointments = &tool{
	name:        "list_appointments",
	title:       "List appointments",
	description: "The household's appointments (service visits, inspections, deliveries) soonest first, with when (in the household time zone), place, status and the task, device and contact they belong to. from and to are days, both included: a timed appointment counts on every day it touches. from defaults to today, except for status planned (the default), where it is 30 days back: a planned appointment that is over but was never closed then shows up marked overdue (close it with complete_appointment or call it off with update_appointment). status: planned (default), done, cancelled or all. Filter by task (id or title), asset and contact. Book one with create_appointment, change it with update_appointment, finish it with complete_appointment.",
	mode:        reading,
	input: fields{
		{"from", date().opt().desc("First day. Default: 30 days back for status planned, today otherwise.")},
		{"to", date().opt().desc("Last day, default: no end.")},
		{"status", enum(append(slices.Clone(contract.AppointmentStatuses), "all")...).def("planned")},
		{"task", taskArg().opt()},
		{"asset", assetArg().opt()},
		{"contact", contactArg().opt()},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		From    *string `json:"from"`
		To      *string `json:"to"`
		Status  string  `json:"status"`
		Task    string  `json:"task"`
		Asset   string  `json:"asset"`
		Contact string  `json:"contact"`
		Limit   int64   `json:"limit"`
		Cursor  *string `json:"cursor"`
	}) (result, error) {
		refs := body{}
		if err := s.appointmentRefs(refs, in.Task, in.Asset, in.Contact); err != nil {
			return result{}, err
		}
		today := s.today()
		lookback := 0
		if in.Status == "planned" {
			lookback = openLookbackDays
		}
		from := or(in.From, dates.AddDays(today, -lookback))
		q := query{"from": from, "to": in.To, "cursor": in.Cursor, "limit": in.Limit}
		for key, id := range refs {
			q[key] = id
		}
		if in.Status != "all" {
			q["status"] = in.Status
		}
		page, err := get(s, contract.OpAppointmentsList, q)
		if err != nil {
			return result{}, err
		}
		zone := s.household.Timezone
		summary := plural(len(page.Items), "appointment") + " from " + from
		if until := or(in.To, ""); until != "" {
			summary += " to " + until
		}
		return result{
			summary: summary + "." + moreHint(page.NextCursor),
			data: row{
				{"appointments", rows(page.Items, func(a contract.Appointment) row {
					return appointmentRow(a, zone).with(entry{"overdue", flag(isOverdue(a, today, zone))})
				})},
				{"nextCursor", page.NextCursor},
			},
		}, nil
	}),
}

var createAppointment = &tool{
	name:        "create_appointment",
	title:       "Book an appointment",
	description: "Adds an appointment. date is the day (YYYY-MM-DD, household time zone); with startTime (HH:MM, 24 hours) it is a timed appointment that ends at endTime (default one hour later; an end on another day needs endDate), without startTime it is an all-day appointment that can run to endDate (at most 14 days in all). task (id or title) links it to a recurring task, for the occurrence the task shows now: completing the appointment with complete_appointment then completes that occurrence, and the task shows the appointment as its next one. asset and contact are optional (the asset defaults to the task's). location is a place, notes Markdown. Check list_appointments first to avoid booking twice.",
	mode:        creating,
	input: fields{
		{"title", str().trim()},
		{"date", date().desc("The day, or the first day of an all-day appointment")},
		{"startTime", clockTime().opt()},
		{"endTime", clockTime().opt()},
		{"endDate", date().opt().desc("Last day; default: the same day as date")},
		{"location", str().trim().opt()},
		{"notes", str().trim().opt().desc("Markdown")},
		{"task", taskArg().opt()},
		{"asset", assetArg().opt()},
		{"contact", contactArg().opt()},
	},
	run: handle(func(s *session, in struct {
		Title     string  `json:"title"`
		Date      string  `json:"date"`
		StartTime *string `json:"startTime"`
		EndTime   *string `json:"endTime"`
		EndDate   *string `json:"endDate"`
		Location  *string `json:"location"`
		Notes     *string `json:"notes"`
		Task      string  `json:"task"`
		Asset     string  `json:"asset"`
		Contact   string  `json:"contact"`
	}) (result, error) {
		zone := s.household.Timezone
		if in.StartTime == nil && in.EndTime != nil {
			return result{}, invalid("endTime needs a startTime; leave both out for an all-day appointment.")
		}
		b := body{"title": in.Title}
		b.set("location", in.Location).set("notes", in.Notes)
		if err := s.appointmentRefs(b, in.Task, in.Asset, in.Contact); err != nil {
			return result{}, err
		}
		if in.StartTime == nil {
			b["allDay"], b["startDate"], b["endDate"] = true, in.Date, or(in.EndDate, in.Date)
		} else {
			b["startsAt"] = instant(in.Date, *in.StartTime, zone)
			if in.EndTime != nil || in.EndDate != nil {
				b["endsAt"] = instant(or(in.EndDate, in.Date), or(in.EndTime, *in.StartTime), zone)
			}
		}
		created, err := send(s, contract.OpAppointmentsCreate, b)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Booked \"" + created.Title + "\": " + describeAppointmentTime(created, zone) + ".",
			data:    appointmentRow(created, zone),
		}, nil
	}),
}

func instant(day, clock, zone string) string { return dates.ISO(dates.ZonedInstant(day, clock, zone)) }

// timeChange is what an update says about when an appointment is.
type timeChange struct {
	date, startTime, endTime, endDate *string
	allDay                            *bool
}

func (c timeChange) given() bool {
	return c.date != nil || c.startTime != nil || c.endTime != nil || c.endDate != nil || c.allDay != nil
}

// reschedule sets the time members of an update: the appointment keeps its length unless an end is given.
func (b body) reschedule(c timeChange, current contract.Appointment, zone string) error {
	allDay := current.AllDay && c.startTime == nil
	if c.allDay != nil {
		allDay = *c.allDay
	}
	hasEnd := c.endTime != nil || c.endDate != nil
	startsAt, endsAt := int64(deref(current.StartsAt)), int64(deref(current.EndsAt))

	if allDay {
		if c.startTime != nil || c.endTime != nil {
			return invalid("An all-day appointment has no times: leave out startTime and endTime, or set allDay to false.")
		}
		first, length := deref(current.StartDate), 0
		if current.AllDay {
			length = dates.DiffDays(deref(current.EndDate), first)
		} else {
			first = dates.LocalDate(zone, startsAt)
			b["allDay"] = true
		}
		first = or(c.date, first)
		b["startDate"], b["endDate"] = first, or(c.endDate, dates.AddDays(first, length))
		return nil
	}

	if current.AllDay {
		if c.startTime == nil {
			return invalid("startTime is needed to make an all-day appointment a timed one.")
		}
		day := or(c.date, deref(current.StartDate))
		b["allDay"], b["startsAt"] = false, instant(day, *c.startTime, zone)
		if hasEnd {
			b["endsAt"] = instant(or(c.endDate, day), or(c.endTime, *c.startTime), zone)
		}
		return nil
	}

	day := or(c.date, dates.LocalDate(zone, startsAt))
	start := dates.ZonedInstant(day, or(c.startTime, dates.LocalTime(zone, startsAt)), zone)
	end := start + (endsAt - startsAt)
	if hasEnd {
		last := dates.LocalDate(zone, endsAt)
		if c.date != nil {
			last = day
		}
		end = dates.ZonedInstant(or(c.endDate, last), or(c.endTime, dates.LocalTime(zone, endsAt)), zone)
	}
	b["startsAt"], b["endsAt"] = dates.ISO(start), dates.ISO(end)
	return nil
}

var updateAppointment = &tool{
	name:        "update_appointment",
	title:       "Change an appointment",
	description: "Changes an appointment; only what you pass changes. To move it pass date and/or startTime: the appointment keeps its length unless you also pass endTime/endDate. startTime on an all-day appointment makes it a timed one, allDay: true makes a timed one all-day. status: cancelled calls it off (it leaves the calendar feeds), planned reopens it, done records that it took place WITHOUT completing its task (use complete_appointment for that). task, asset and contact take an id or name, null removes the link (a new task is linked for the occurrence it shows now). location and notes: an empty string clears them.",
	mode:        updating,
	input: fields{
		{"id", appointmentID()},
		{"title", str().trim().opt()},
		{"date", date().opt().desc("Move to this day")},
		{"startTime", clockTime().opt()},
		{"endTime", clockTime().opt()},
		{"endDate", date().opt()},
		{"allDay", boolean().opt()},
		{"location", str().trim().opt()},
		{"notes", str().trim().opt().desc("Markdown")},
		{"status", enum(contract.AppointmentStatuses...).opt()},
		{"task", taskArg().orNull().opt()},
		{"asset", assetArg().orNull().opt()},
		{"contact", contactArg().orNull().opt()},
	},
	run: handle(func(s *session, in struct {
		ID        string             `json:"id"`
		Title     *string            `json:"title"`
		Date      *string            `json:"date"`
		StartTime *string            `json:"startTime"`
		EndTime   *string            `json:"endTime"`
		EndDate   *string            `json:"endDate"`
		AllDay    *bool              `json:"allDay"`
		Location  *string            `json:"location"`
		Notes     *string            `json:"notes"`
		Status    *string            `json:"status"`
		Task      schema.Opt[string] `json:"task"`
		Asset     schema.Opt[string] `json:"asset"`
		Contact   schema.Opt[string] `json:"contact"`
	}) (result, error) {
		zone := s.household.Timezone
		change := timeChange{in.Date, in.StartTime, in.EndTime, in.EndDate, in.AllDay}
		var current contract.Appointment
		var err error
		if change.given() {
			if current, err = get(s, contract.OpAppointmentsGet, nil, in.ID); err != nil {
				return result{}, err
			}
		}
		b := body{}
		if err := s.appointmentRefs(b, deref(in.Task.V), deref(in.Asset.V), deref(in.Contact.V)); err != nil {
			return result{}, err
		}
		if change.given() {
			if err := b.reschedule(change, current, zone); err != nil {
				return result{}, err
			}
		}
		for key, ref := range map[string]schema.Opt[string]{"taskId": in.Task, "assetId": in.Asset, "contactId": in.Contact} {
			if ref.Set && ref.V == nil {
				b[key] = nil
			}
		}
		b.set("title", in.Title).set("location", in.Location).set("notes", in.Notes).set("status", in.Status)
		if len(b) == 0 {
			return result{}, invalid("Pass at least one field to change.")
		}
		updated, err := send(s, contract.OpAppointmentsUpdate, b, in.ID)
		if err != nil {
			return result{}, err
		}
		summary := "Updated \"" + updated.Title + "\": " + describeAppointmentTime(updated, zone)
		if updated.Status != "planned" {
			summary += " (" + updated.Status + ")"
		}
		return result{summary: summary + ".", data: appointmentRow(updated, zone)}, nil
	}),
}

var completeAppointment = &tool{
	name:        "complete_appointment",
	title:       "Mark an appointment done",
	description: "Records that an appointment took place: it becomes done and, when it belongs to a task, the occurrence it was booked for is completed too (as the token's user, with the optional note; completedDate backdates it, default today) and the next due date follows. If that occurrence was settled meanwhile (completed or skipped by hand), the task is left as it is. Repeating it changes nothing. A cancelled appointment cannot be completed (reopen it with update_appointment first). Undoing the task's completion later with undo_completion does not reopen the appointment.",
	mode:        updating,
	input: fields{
		{"id", appointmentID()},
		{"note", str().trim().opt().desc("Optional remark stored with the task's completion.")},
		{"completedDate", date().opt().desc("When it was done, YYYY-MM-DD; default today.")},
	},
	run: handle(func(s *session, in struct {
		ID            string  `json:"id"`
		Note          *string `json:"note"`
		CompletedDate string  `json:"completedDate"`
	}) (result, error) {
		at, err := s.completedAt(in.CompletedDate)
		if err != nil {
			return result{}, err
		}
		b := body{}
		done, err := send(s, contract.OpAppointmentsComplete, b.set("note", in.Note).set("completedAt", at), in.ID)
		if err != nil {
			return result{}, err
		}
		a := done.Appointment
		var completion, task any
		part := ""
		if done.Task != nil {
			users, err := s.users()
			if err != nil {
				return result{}, err
			}
			task = taskRow(*done.Task, userNames(users))
			part = " (the task \"" + done.Task.Title + "\" was left as it is)"
		}
		if done.Completion != nil {
			completion = completionRow(*done.Completion)
			title := "undefined"
			if done.Task != nil {
				title = done.Task.Title
			}
			part = " and completed the task \"" + title + "\""
		}
		summary := "Marked \"" + a.Title + "\" done" + part + "."
		if done.Replayed {
			summary = "\"" + a.Title + "\" was already done."
		}
		return result{summary: summary, data: row{
			{"appointment", appointmentRow(a, s.household.Timezone)},
			{"completion", completion},
			{"task", task},
			{"replayed", flag(done.Replayed)},
		}}, nil
	}),
}
