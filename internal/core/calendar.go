package core

import (
	"cmp"
	"regexp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	estimateHorizonDays = 45
	warrantyHorizonDays = 365
	// appointmentLookbackDays: how long an appointment that is over stays in a calendar.
	appointmentLookbackDays = 30
)

// CalendarEntry is one thing that belongs in a calendar: what the iCal feed turns into an event and what calendar sync
// pushes into a connected calendar. Only titles, places and dates are in it: never notes, task descriptions, comments
// or anything from a secret block.
type CalendarEntry struct {
	Kind   string
	ItemID string
	// Instance is the occurrence of something that comes round (a task), "" for everything else.
	Instance string
	// UID is stable and has safe characters only: `task-<id>-<occurrence>`, `appointment-<id>`, ...
	UID         string
	When        ItemWhen
	Summary     string
	Description string
	Location    *string
	// Path is where the item lives in the app; the consumer adds the origin.
	Path string
	// Status is CONFIRMED or TENTATIVE, "" for none.
	Status string
	// Busy: shows as busy (appointments with a time).
	Busy bool
	// Alarmable: whether a reminder belongs to it (not for estimates, nor for appointments that are over).
	Alarmable bool
	// LastModified is the last change of the item itself, in ms.
	LastModified int64
	Categories   []string
}

type EntryOptions struct {
	Locale string
	// Scope is mine (tasks and appointments UserID is one of the assignees of, or that have none) or all.
	Scope  string
	UserID *string
	// IncludeEstimated adds estimated dates (medium confidence, within 45 days) for tasks without a due date.
	IncludeEstimated                                                  bool
	Tasks, Preparations, Defects, Warranties, Appointments, Insurance bool
	// SkipTaskSources leaves out tasks from these external sources: another entry stands for them.
	SkipTaskSources []string
}

var unsafeUID = regexp.MustCompile(`[^A-Za-z0-9:._-]`)

func uidPart(value string) string { return unsafeUID.ReplaceAllString(value, "_") }

func day(date string) ItemWhen {
	return ItemWhen{AllDay: true, StartDate: date, EndDate: dates.AddDays(date, 1)}
}

func entrySkipped(kind, itemID string) {
	// Ids only: titles are household data.
	logs.Warn("calendar.entry_skipped", "kind", kind, "itemId", itemID)
}

// entries gathers the entries of one calendar.
type entries struct {
	c   *app.Ctx
	o   EntryOptions
	out []CalendarEntry
}

func (e *entries) t(key string, args ...i18n.Args) string { return i18n.T(e.o.Locale, key, args...) }

// place is the description of where something is, with more lines after it.
func (e *entries) place(asset, room *string, extra ...string) string {
	var lines []string
	if a := filled(asset); a != nil {
		lines = append(lines, e.t("cal_asset_line", i18n.Args{"name": *a}))
	}
	if r := filled(room); r != nil {
		lines = append(lines, e.t("cal_room_line", i18n.Args{"name": *r}))
	}
	return strings.Join(append(lines, extra...), "\n")
}

// readCalendarEntries is what the options ask for: the next occurrence of every active task the scope covers,
// preparations, defect deadlines, warranty ends, appointments and cancellation deadlines of insurance policies. The iCal
// feed and calendar sync both read this, so they never disagree. The result is in no particular order. An item whose
// stored date no request could have written is left out and logged.
func readCalendarEntries(c *app.Ctx, o EntryOptions) ([]CalendarEntry, error) {
	e := &entries{c: c, o: o, out: []CalendarEntry{}}
	for _, part := range []struct {
		wanted bool
		add    func() error
	}{
		{o.Tasks || o.Preparations, e.tasks},
		{o.Defects, e.defects},
		{o.Warranties, e.warranties},
		{o.Insurance, e.insurance},
		{o.Appointments, e.appointments},
	} {
		if !part.wanted {
			continue
		}
		if err := part.add(); err != nil {
			return nil, err
		}
	}
	return e.out, nil
}

type calendarTask struct {
	ID, Title, Category, AssignMode string
	SnoozedUntil                    *string
	UpdatedAt                       dates.Instant
	AssetName, RoomName, AssetRoom  *string
	State                           row.TaskState
}

// scoped says whether something with these assignees is the caller's.
func (e *entries) scoped(assignMode string, assignees []string) bool {
	return e.o.Scope == contract.FeedScopeAll || assignMode == contract.AssignModeNone ||
		e.o.UserID != nil && slices.Contains(assignees, *e.o.UserID)
}

// readTasks are the active, not snoozed tasks the scope covers and no other entry stands for, with their verdict.
func (e *entries) readTasks() ([]calendarTask, error) {
	var f db.Filter
	f.Add("t.archived_at IS NULL")
	if len(e.o.SkipTaskSources) > 0 {
		f.Add("t.external_source IS NULL OR t.external_source NOT IN (?)", db.In(e.o.SkipTaskSources))
	}
	found, err := db.Query[calendarTask](e.c.DB, "SELECT t.id, t.title, t.category, t.assign_mode, t.snoozed_until, t.updated_at,"+
		" a.name, r.name, ar.name, "+row.TaskStateTable.Cols("s")+` FROM tasks t JOIN task_state s ON s.task_id = t.id
		LEFT JOIN assets a ON a.id = t.asset_id LEFT JOIN rooms r ON r.id = t.room_id LEFT JOIN rooms ar ON ar.id = a.room_id `+
		f.Where(), f.Args...)
	return slices.DeleteFunc(found, func(r calendarTask) bool {
		return r.State.Status == contract.DueStatusSnoozed || r.SnoozedUntil != nil && *r.SnoozedUntil > e.c.Today ||
			!e.scoped(r.AssignMode, r.State.CurrentAssigneeUserIDs)
	}), err
}

type dated struct {
	date      string
	estimated bool
}

// datedOf is where a task shows up: its due date, or (when wanted) a medium-confidence estimate within the next 45 days.
func (e *entries) datedOf(s row.TaskState) *dated {
	if s.DueDate != nil && *s.DueDate != "" {
		return &dated{date: *s.DueDate}
	}
	estimate := s.Estimate
	if e.o.IncludeEstimated && estimate != nil && estimate.Confidence == "medium" && estimate.Date >= e.c.Today &&
		dates.DiffDays(estimate.Date, e.c.Today) <= estimateHorizonDays {
		return &dated{estimate.Date, true}
	}
	return nil
}

func estimateStatus(estimated bool) (status, prefix string) {
	if estimated {
		return "TENTATIVE", "~ "
	}
	return "CONFIRMED", ""
}

func (e *entries) tasks() error {
	rows, err := e.readTasks()
	if err != nil {
		return err
	}
	byID := map[string]calendarTask{}
	when := map[string]dated{}
	states := map[string]row.TaskState{}
	for _, r := range rows {
		d := e.datedOf(r.State)
		if d == nil {
			continue
		}
		if !dates.IsSupported(d.date) {
			entrySkipped(contract.CalendarItemKindTaskDue, r.ID)
			continue
		}
		byID[r.ID], when[r.ID], states[r.ID] = r, *d, r.State
		if !e.o.Tasks {
			continue
		}
		span, extra := day(d.date), []string{}
		if start := filled(r.State.WindowStart); !d.estimated && start != nil && *start < d.date {
			span.StartDate = *start
			extra = append(extra, e.t("cal_window_note", i18n.Args{"from": *start, "to": d.date}))
		}
		if d.estimated {
			extra = append(extra, e.t("cal_estimated_note"))
		}
		status, prefix := estimateStatus(d.estimated)
		e.out = append(e.out, CalendarEntry{
			Kind: contract.CalendarItemKindTaskDue, ItemID: r.ID, Instance: r.State.OccurrenceKey,
			UID: "task-" + uidPart(r.ID) + "-" + uidPart(r.State.OccurrenceKey), When: span, Summary: prefix + r.Title,
			Description: e.place(r.AssetName, cmp.Or(r.RoomName, r.AssetRoom), extra...), Path: "/tasks/" + r.ID,
			Status: status, Alarmable: !d.estimated, LastModified: int64(r.UpdatedAt),
			Categories: []string{e.t("category_" + r.Category)},
		})
	}
	if !e.o.Preparations || len(states) == 0 {
		return nil
	}
	return e.preparations(byID, when, states)
}

func (e *entries) preparations(byID map[string]calendarTask, when map[string]dated, states map[string]row.TaskState) error {
	preps, err := preparationsForTasks(e.c, states)
	if err != nil {
		return err
	}
	type changed struct {
		ID, TaskID string
		UpdatedAt  dates.Instant
	}
	ids := make([]string, 0, len(states))
	for id := range states {
		ids = append(ids, id)
	}
	stamps, err := db.Query[changed](e.c.DB,
		"SELECT id, task_id, updated_at FROM task_preparations WHERE task_id IN (?) ORDER BY sort_order, created_at, id", db.In(ids))
	if err != nil {
		return err
	}
	updated := map[string]int64{}
	var order []string
	for _, s := range stamps {
		updated[s.ID] = int64(s.UpdatedAt)
		if !slices.Contains(order, s.TaskID) {
			order = append(order, s.TaskID)
		}
	}
	for _, taskID := range order {
		r, d := byID[taskID], when[taskID]
		status, prefix := estimateStatus(d.estimated)
		for _, prep := range preps[taskID] {
			if prep.State == "done" || prep.State == "in_stock_skip" {
				continue
			}
			var date string
			switch {
			case prep.LeadDays != nil:
				date = dates.AddDays(d.date, -int(*prep.LeadDays))
			case prep.State == "now":
				date = d.date
			default:
				continue
			}
			description := e.t("cal_prep_for", i18n.Args{"task": r.Title})
			if d.estimated {
				description += "\n" + e.t("cal_estimated_note")
			}
			e.out = append(e.out, CalendarEntry{
				Kind: contract.CalendarItemKindPreparations, ItemID: prep.ID, Instance: r.State.OccurrenceKey,
				UID: "prep-" + uidPart(prep.ID) + "-" + uidPart(r.State.OccurrenceKey), When: day(date),
				Summary: prefix + e.t("cal_prep_summary", i18n.Args{"title": prep.Title}), Description: description,
				Path: "/tasks/" + r.ID, Status: status, Alarmable: !d.estimated,
				LastModified: max(int64(r.UpdatedAt), updated[prep.ID]),
			})
		}
	}
	return nil
}

func (e *entries) defects() error {
	type defect struct {
		ID, Title, Deadline string
		Number              int64
		UpdatedAt           dates.Instant
		Room, Asset         *string
	}
	open, err := db.Query[defect](e.c.DB, `SELECT d.id, d.title, d.deadline_date, d.number, d.updated_at, r.name, a.name
		FROM defects d LEFT JOIN rooms r ON r.id = d.room_id LEFT JOIN assets a ON a.id = d.asset_id
		WHERE d.deadline_date IS NOT NULL AND d.status NOT IN (?, ?)`, contract.DefectStatusFixed, contract.DefectStatusRejected)
	for _, d := range open {
		if !dates.IsSupported(d.Deadline) {
			entrySkipped(contract.CalendarItemKindDefectDeadlines, d.ID)
			continue
		}
		e.out = append(e.out, CalendarEntry{
			Kind: contract.CalendarItemKindDefectDeadlines, ItemID: d.ID, UID: "defect-" + uidPart(d.ID) + "-deadline",
			When: day(d.Deadline), Summary: e.t("cal_defect_summary", i18n.Args{"number": d.Number, "title": d.Title}),
			Description: e.place(d.Asset, d.Room), Path: "/defects/" + d.ID, Alarmable: true,
			LastModified: int64(d.UpdatedAt),
		})
	}
	return err
}

func (e *entries) warranties() error {
	until := dates.AddDays(e.c.Today, warrantyHorizonDays)
	type asset struct {
		ID, Name        string
		Until, Extended *string
		UpdatedAt       dates.Instant
		Room            *string
	}
	found, err := db.Query[asset](e.c.DB, `SELECT a.id, a.name, a.warranty_until, a.warranty_extended_until, a.updated_at, r.name
		FROM assets a LEFT JOIN rooms r ON r.id = a.room_id WHERE a.archived_at IS NULL`)
	for _, a := range found {
		ends := max(or(a.Until, ""), or(a.Extended, ""))
		if ends == "" || ends < e.c.Today || ends > until {
			continue
		}
		e.out = append(e.out, CalendarEntry{
			Kind: contract.CalendarItemKindWarrantyEnds, ItemID: a.ID, UID: "warranty-" + uidPart(a.ID), When: day(ends),
			Summary:     e.t("cal_warranty_summary", i18n.Args{"name": a.Name}),
			Description: e.place(nil, a.Room, e.t("cal_warranty_line", i18n.Args{"date": ends})),
			Path:        "/assets/" + a.ID, Alarmable: true, LastModified: int64(a.UpdatedAt),
		})
	}
	return err
}

func (e *entries) insurance() error {
	active, err := db.List[row.InsurancePolicy](e.c.DB, "WHERE archived_at IS NULL AND end_date IS NOT NULL")
	for _, p := range active {
		deadline := cancellationDeadline(p)
		// One whose deadline has passed has nothing left to remind of; it comes back when somebody moves the end date.
		if deadline == nil || *deadline < e.c.Today {
			continue
		}
		e.out = append(e.out, CalendarEntry{
			Kind: contract.CalendarItemKindInsuranceDeadlines, ItemID: p.ID, UID: "insurance-" + uidPart(p.ID) + "-cancel",
			When: day(*deadline), Summary: e.t("cal_insurance_summary", i18n.Args{"title": p.Title}),
			Description: e.place(nil, nil, e.t("cal_insurance_line", i18n.Args{"date": *p.EndDate})),
			Path:        "/insurance/" + p.ID, Alarmable: true, LastModified: int64(p.UpdatedAt),
		})
	}
	return err
}

func (e *entries) appointments() error {
	zone := config.TimeZone()
	lookback := e.c.Now - appointmentLookbackDays*dates.DayMS
	type booked struct {
		row.Appointment
		TaskTitle, TaskAssignMode *string
		Assignees                 []string
		AssetName                 *string
	}
	// The dates are a day wider than needed (the day after the last one is the instant that counts): the exact check
	// below does the rest, this only keeps the history out of memory.
	found, err := db.Query[booked](e.c.DB, "SELECT "+row.AppointmentTable.Cols("a")+`, t.title, t.assign_mode,
		s.current_assignee_user_ids, k.name FROM appointments a LEFT JOIN tasks t ON t.id = a.task_id
		LEFT JOIN task_state s ON s.task_id = a.task_id LEFT JOIN assets k ON k.id = a.asset_id
		WHERE a.status <> ? AND (NOT a.all_day AND a.ends_at >= ? OR a.all_day AND a.end_date >= ?)`,
		contract.AppointmentStatusCancelled, lookback, dates.AddDays(dates.LocalDate(zone, lookback), -1))
	for _, a := range found {
		var supported bool
		if a.AllDay {
			supported = dates.IsSupported(*a.StartDate) && dates.IsSupported(*a.EndDate)
		} else {
			supported = dates.IsSupportedInstant(int64(*a.StartsAt)) && dates.IsSupportedInstant(int64(*a.EndsAt))
		}
		if !supported {
			entrySkipped(contract.CalendarItemKindAppointments, a.ID)
			continue
		}
		if _, end, _ := appointmentSpan(a.Appointment, zone); end < lookback {
			continue
		}
		if a.TaskID != nil && !e.scoped(or(a.TaskAssignMode, ""), a.Assignees) {
			continue
		}
		var extra []string
		if title := filled(a.TaskTitle); title != nil {
			extra = append(extra, e.t("cal_prep_for", i18n.Args{"task": *title}))
		}
		e.out = append(e.out, CalendarEntry{
			Kind: contract.CalendarItemKindAppointments, ItemID: a.ID, UID: "appointment-" + uidPart(a.ID),
			When: appointmentWhen(a.Appointment), Summary: a.Title, Description: e.place(a.AssetName, nil, extra...),
			Location: filled(a.Location), Path: "/appointments/" + a.ID, Busy: !a.AllDay,
			Alarmable: a.Status == contract.AppointmentStatusPlanned, LastModified: int64(a.UpdatedAt),
		})
	}
	return err
}
