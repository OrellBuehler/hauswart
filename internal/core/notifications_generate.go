package core

import (
	"context"
	"math"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// An overdue task is announced when it becomes overdue and then weekly, four times in all.
	overdueReminders  = 4
	overdueRepeatDays = 7
)

// candidate is an active task with its verdict.
type candidate struct {
	task  row.Task
	state row.TaskState
}

func (n candidate) recipients(people []Recipient) []Recipient {
	if n.task.AssignMode != contract.AssignModeNone && n.task.NotifyMode == contract.NotifyModeAssignee {
		named := slices.DeleteFunc(slices.Clone(people), func(p Recipient) bool {
			return !slices.Contains(n.state.CurrentAssigneeUserIDs, p.ID)
		})
		if len(named) > 0 {
			return named
		}
	}
	return people
}

// dueSoon: open within the lead window. Progress-based tasks (x per month) only speak up once due, but a counter task with
// a time limit has a fixed or estimated date besides its progress and announces that.
func (n candidate) dueSoon(today string, fallback int64) bool {
	s := n.state
	return s.Status == "open" && s.DueDate != nil &&
		(s.Progress == nil || s.DueKind == "exact" || s.DueKind == "estimated") &&
		int64(dates.DiffDays(*s.DueDate, today)) <= or(n.task.DueSoonDays, fallback)
}

// activeCandidates are the tasks that may speak up: not archived and not snoozed.
func activeCandidates(c *app.Ctx) ([]candidate, error) {
	type joined struct {
		Task  row.Task
		State row.TaskState
	}
	rows, err := db.Query[joined](c.DB, "SELECT "+row.TaskTable.Cols("t")+", "+row.TaskStateTable.Cols("s")+
		" FROM tasks t JOIN task_state s ON s.task_id = t.id WHERE t.archived_at IS NULL")
	out := make([]candidate, 0, len(rows))
	for _, r := range rows {
		if r.State.Status != "snoozed" && (r.Task.SnoozedUntil == nil || *r.Task.SnoozedUntil <= c.Today) {
			out = append(out, candidate{r.Task, r.State})
		}
	}
	return out, err
}

type announcement struct {
	n  DeliverableNotification
	to Recipient
}

// generateNotifications turns the task states into notifications: a preparation that became relevant, a task coming up,
// due or overdue, and one digest per person and day. Every notification has a dedupe key, so it may run as often as
// liked: a stage is announced once per person and occurrence, and once more after a snooze.
// It answers how many were created.
func generateNotifications(ctx context.Context, c *app.Ctx) (int64, error) {
	var made []announcement
	err := c.Tx(func() error {
		var err error
		made, err = announceTasks(c)
		return err
	})
	if err != nil {
		return 0, err
	}
	for _, a := range made {
		if err := deliverToChannels(ctx, c, a.n, []Recipient{a.to}); err != nil {
			return int64(len(made)), err
		}
	}
	return int64(len(made)), nil
}

// announceTasks stores the notifications that are new.
func announceTasks(c *app.Ctx) (made []announcement, err error) {
	household, err := GetHousehold(c)
	if err != nil {
		return nil, err
	}
	people, err := db.Query[Recipient](c.DB, "SELECT id, locale FROM users")
	if err != nil || len(people) == 0 {
		return nil, err
	}
	active, err := activeCandidates(c)
	if err != nil {
		return nil, err
	}
	states := make(map[string]row.TaskState, len(active))
	for _, n := range active {
		states[n.task.ID] = n.state
	}
	preps, err := preparationsForTasks(c, states)
	if err != nil {
		return nil, err
	}
	// Open notes per asset: the notice of a task that is (nearly) due says how many issues wait for it.
	type count struct {
		AssetID string
		N       int64
	}
	counts, err := db.Query[count](c.DB, "SELECT asset_id, count(*) FROM asset_notes WHERE status = 'open' GROUP BY asset_id")
	if err != nil {
		return nil, err
	}
	notes := map[string]int64{}
	for _, n := range counts {
		notes[n.AssetID] = n.N
	}

	emit := func(to []Recipient, n NewNotification, occurrence *string) error {
		key := n.DedupeKey
		for _, person := range to {
			n.UserID, n.DedupeKey = &person.ID, key+":"+person.ID
			stored, err := createNotification(c, n)
			if err != nil {
				return err
			}
			if stored == nil {
				continue
			}
			deliverable, err := deliverableOf(*stored, occurrence)
			if err != nil {
				return err
			}
			made = append(made, announcement{deliverable, person})
		}
		return nil
	}

	soonDays := household.Settings.DueSoonDays
	for _, n := range active {
		task, state := n.task, n.state
		to := n.recipients(people)
		base := task.ID + ":" + state.OccurrenceKey
		// Postponing asks to be reminded again on that day, so a snooze that has ended starts the stages anew.
		if until := filled(task.SnoozedUntil); until != nil {
			base += ":after-" + *until
		}
		// The stage texts name the due date (the hard limit, if there is one); a preparation is about the date the task is
		// shown with, which may be the earlier guess.
		date := or(state.DueDate, "")
		if state.DueDate == nil && state.Estimate != nil {
			date = state.Estimate.Date
		}
		due, err := stateToDue(state)
		if err != nil {
			return nil, err
		}
		shown := or(engine.ShownDate(due), "")
		stage := func(kind, key, title string, params map[string]any) error {
			return emit(to, NewNotification{Kind: kind, TaskID: &task.ID, DedupeKey: base + ":" + key, TitleKey: title,
				Params: params, URL: ptr("/tasks/" + task.ID)}, &state.OccurrenceKey)
		}
		for _, p := range preps[task.ID] {
			if p.State != contract.PreparationStateNow {
				continue
			}
			if err := stage(contract.NotificationKindPrep, "prep-"+p.ID, contract.NotificationTitleKeyNotificationPrep,
				map[string]any{"title": task.Title, "prep": p.Title, "date": shown}); err != nil {
				return nil, err
			}
		}
		// The title key and params of "due soon" and "due", with the open notes of the asset when there are any.
		upcoming := func(kind, title, withNotes string) error {
			params := map[string]any{"title": task.Title, "date": date}
			if waiting := notes[or(task.AssetID, "")]; waiting > 0 {
				title, params["notes"] = withNotes, waiting
			}
			return stage(kind, kind, title, params)
		}
		switch {
		case n.dueSoon(c.Today, soonDays):
			err = upcoming(contract.NotificationKindDueSoon, contract.NotificationTitleKeyNotificationDueSoon,
				contract.NotificationTitleKeyNotificationDueSoonNotes)
		case state.Status == "due":
			err = upcoming(contract.NotificationKindDue, contract.NotificationTitleKeyNotificationDue,
				contract.NotificationTitleKeyNotificationDueNotes)
		case state.Status == "overdue" && filled(state.DueDate) != nil:
			since := dates.DiffDays(c.Today, dates.AddDays(*state.DueDate, int(task.GraceDays)+1))
			if week := int(math.Floor(float64(since) / overdueRepeatDays)); week < overdueReminders {
				err = stage(contract.NotificationKindOverdue, "overdue:"+strconv.Itoa(week),
					contract.NotificationTitleKeyNotificationOverdue, map[string]any{
						"title": task.Title, "date": *state.DueDate, "days": dates.DiffDays(c.Today, *state.DueDate),
					})
			}
		}
		if err != nil {
			return nil, err
		}
	}

	if c.Now < dates.ZonedInstant(c.Today, household.Settings.DigestTime, config.TimeZone()) {
		return made, nil
	}
	for _, person := range people {
		var overdue, due, soon int
		for _, n := range active {
			if !slices.ContainsFunc(n.recipients(people), func(p Recipient) bool { return p.ID == person.ID }) {
				continue
			}
			switch n.state.Status {
			case "overdue":
				overdue++
			case "due":
				due++
			}
			if n.dueSoon(c.Today, soonDays) {
				soon++
			}
		}
		if overdue+due+soon == 0 {
			continue
		}
		if err := emit([]Recipient{person}, NewNotification{Kind: contract.NotificationKindDigest,
			DedupeKey: "digest:" + c.Today, TitleKey: contract.NotificationTitleKeyNotificationDigest,
			Params: map[string]any{"overdue": overdue, "due": due, "soon": soon}, URL: ptr("/")}, nil); err != nil {
			return nil, err
		}
	}
	return made, nil
}
