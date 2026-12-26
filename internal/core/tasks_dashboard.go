package core

import (
	"cmp"
	"encoding/json/v2"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	defaultStatsDays = 90
	maxStatsDays     = 800
)

type UpcomingTasks struct {
	Counts       contract.DashboardCounts
	Upcoming     contract.DashboardUpcoming
	Preparations []contract.DashboardPreparation
}

// upcomingRecord is an active task with its verdict and the names the dashboard shows.
type upcomingRecord struct {
	row.Task
	State                                           row.TaskState
	AssetName, AssetRoomID, RoomName, AssetRoomName *string
	OpenNoteCount, StepCount                        int64
	NextAppointment                                 *string
}

func odometerAssetOfTrigger(raw []byte) *string {
	var t struct {
		Type     string `json:"type"`
		EntityID any    `json:"entityId"`
	}
	if json.Unmarshal(raw, &t) != nil || t.Type != "counter_delta" {
		return nil
	}
	entity, _ := t.EntityID.(string)
	if id, ok := taskOdometerAsset(entity); ok {
		return &id
	}
	return nil
}

// upcomingTasks is the task part of the dashboard, of one asset when it is given.
func upcomingTasks(c *app.Ctx, assetID *string) (out UpcomingTasks, err error) {
	var f db.Filter
	f.Add("t.archived_at IS NULL")
	if id := filled(assetID); id != nil {
		f.Add("t.asset_id = ?", *id)
	}
	found, err := db.Query[upcomingRecord](c.DB, "SELECT "+row.TaskTable.Cols("t")+", "+row.TaskStateTable.Cols("s")+
		", a.name, a.room_id, r.name, ar.name, "+openNoteCountSQL("t.asset_id")+", "+stepCountSQL("t.id")+", "+
		nextAppointmentSQL("t.id")+" FROM tasks t JOIN task_state s ON s.task_id = t.id LEFT JOIN assets a ON a.id = t.asset_id"+
		" LEFT JOIN rooms r ON r.id = t.room_id LEFT JOIN rooms ar ON ar.id = a.room_id "+f.Where(), f.Args...)
	if err != nil {
		return out, err
	}
	type person struct{ ID, Name string }
	users, err := db.Query[person](c.DB, "SELECT id, coalesce(display_name, username) FROM users")
	if err != nil {
		return out, err
	}
	people := byID(users, func(p person) string { return p.ID })

	awake := map[string]row.TaskState{}
	for _, r := range found {
		if r.SnoozedUntil == nil || *r.SnoozedUntil <= c.Today {
			awake[r.ID] = r.State
		}
	}
	preps, err := preparationsForTasks(c, awake)
	if err != nil {
		return out, err
	}

	items := make([]engine.UpcomingItem[upcomingRecord], len(found))
	var now []engine.PrepItem
	for i, r := range found {
		s := r.State
		due := engine.Due{Status: s.Status, DueDate: s.DueDate, DueKind: s.DueKind, OccurrenceKey: s.OccurrenceKey,
			Reasons: s.Reasons, Estimate: s.Estimate, Progress: s.Progress}
		items[i] = engine.UpcomingItem[upcomingRecord]{Task: r, TaskID: r.ID, Title: r.Title, Due: due}
		for _, p := range preps[r.ID] {
			if p.State == contract.PreparationStateNow {
				now = append(now, engine.PrepItem{TaskID: r.ID, Title: r.Title, PrepID: p.ID, Label: &p.Title,
					State: p.State, Date: engine.ShownDate(due)})
			}
		}
	}
	upcoming := engine.SortUpcoming(items, c.Today, contract.DashboardHorizonDays)
	engine.SortPreparations(now)

	var broken error
	show := func(list []engine.UpcomingItem[upcomingRecord]) []contract.DashboardTask {
		return mapSlice(list, func(item engine.UpcomingItem[upcomingRecord]) contract.DashboardTask {
			r := item.Task
			assignees := r.State.CurrentAssigneeUserIDs
			t := contract.DashboardTask{
				TaskID: r.ID, Title: r.Title, Category: r.Category, Priority: r.Priority, AssetID: r.AssetID, AssetName: r.AssetName,
				RoomID: cmp.Or(r.RoomID, r.AssetRoomID), RoomName: cmp.Or(r.RoomName, r.AssetRoomName), AssigneeUserIDs: assignees,
				AssigneeNames: []string{}, Status: item.Due.Status, DueKind: item.Due.DueKind, Date: item.Date,
				Estimated: item.Estimated, Estimate: item.Due.Estimate, Progress: item.Due.Progress,
				OpenNoteCount: r.OpenNoteCount, StepCount: &r.StepCount, OdometerAssetID: odometerAssetOfTrigger(r.Trigger),
				OccurrenceKey: &r.State.OccurrenceKey,
			}
			if len(assignees) > 0 {
				t.AssigneeUserID = &assignees[0]
				if p, ok := people[assignees[0]]; ok {
					t.AssigneeName = &p.Name
				}
			}
			for _, id := range assignees {
				if p, ok := people[id]; ok {
					t.AssigneeNames = append(t.AssigneeNames, p.Name)
				}
			}
			next, err := parseNextAppointment(r.NextAppointment)
			if err != nil {
				broken = err
			}
			t.NextAppointment = next
			return t
		})
	}
	out.Upcoming = contract.DashboardUpcoming{
		Overdue: show(upcoming.Overdue), Today: show(upcoming.Today), ThisWeek: show(upcoming.ThisWeek),
		Later: show(upcoming.Later), SignalBased: show(upcoming.SignalBased),
	}
	out.Preparations = mapSlice(now, func(p engine.PrepItem) contract.DashboardPreparation {
		return contract.DashboardPreparation{
			TaskID: p.TaskID, TaskTitle: p.Title, PrepID: p.PrepID, Title: or(p.Label, ""), State: p.State, Date: p.Date,
		}
	})
	out.Counts = contract.DashboardCounts{
		Overdue: int64(len(upcoming.Overdue)), Today: int64(len(upcoming.Today)), ThisWeek: int64(len(upcoming.ThisWeek)),
		Preparations: int64(len(out.Preparations)),
	}
	return out, broken
}

// Dashboard is everything the start page shows to the caller.
func Dashboard(c *app.Ctx) (out contract.Dashboard, err error) {
	tasks, err := upcomingTasks(c, nil)
	if err != nil {
		return out, err
	}
	out = contract.Dashboard{Today: c.Today, GeneratedAt: c.Instant(), Counts: tasks.Counts, Upcoming: tasks.Upcoming,
		Preparations: tasks.Preparations}
	if out.RecentCompletions, err = recentCompletions(c, nil, contract.DashboardRecentCompletions); err != nil {
		return out, err
	}
	defects, err := selectAllDefects(c, contract.ListDefectsQuery{Active: ptr(true)})
	if err != nil {
		return out, err
	}
	out.OpenDefects = mapSlice(defects, func(d contract.Defect) contract.DashboardDefect {
		return contract.DashboardDefect{ID: d.ID, Title: d.Title, Date: d.DeadlineDate, Number: d.Number, Status: d.Status,
			Severity: d.Severity, RoomName: d.RoomName, AssetName: d.AssetName}
	})
	warranties, err := dashboardWarranties(c)
	if err != nil {
		return out, err
	}
	out.ExpiringWarranties = mapSlice(warranties, func(w contract.Warranty) contract.DashboardWarranty {
		return contract.DashboardWarranty{ID: w.AssetID, Title: w.AssetName, Date: &w.EffectiveUntil, AssetID: w.AssetID,
			Status: w.Status, DaysLeft: w.DaysLeft}
	})
	if out.OrderNow, err = OrderNow(c); err != nil {
		return out, err
	}
	if out.CostsYearToDate, err = CostsYearToDate(c); err != nil {
		return out, err
	}
	// Each of these is one card and must not take everything else down with it.
	if balances, err := DashboardBalances(c); err != nil {
		logs.Error("dashboard.balances_failed", err)
	} else {
		out.Balances = &balances
	}
	if alerts, err := DashboardBudgetAlerts(c); err != nil {
		logs.Error("dashboard.budget_alerts_failed", err)
	} else {
		out.BudgetAlerts = &alerts
	}
	if out.PendingFinanceSuggestions, err = countPendingSuggestions(c, c.User.ID); err != nil {
		return out, err
	}
	if out.ReviewNeededCount, err = CountReviewNeeded(c); err != nil {
		return out, err
	}
	out.PendingReceiptCount, err = CountAITasks(c, new(contract.AITaskStatusPending), nil)
	return out, err
}

// Stats are completions per person and category over a range of completion dates, by default the last 90 days.
func Stats(c *app.Ctx, q contract.StatsQuery) (out contract.Stats, err error) {
	to := or(q.To, c.Today)
	from := or(q.From, dates.AddDays(to, -(defaultStatsDays-1)))
	if from > to {
		return out, app.InvalidIn("query", "from", "Must not be after to")
	}
	if dates.DiffDays(to, from) >= maxStatsDays {
		return out, app.InvalidIn("query", "from", "The range may span at most "+strconv.Itoa(maxStatsDays)+" days")
	}
	rows, err := db.Query[engine.StatsCompletion](c.DB, "SELECT c.user_id, c.kind, t.category, c.completed_date,"+
		" c.due_date_at_completion FROM task_completions c JOIN tasks t ON t.id = c.task_id"+
		" WHERE c.revoked_at IS NULL AND c.completed_date >= ? AND c.completed_date <= ?", from, to)
	if err != nil {
		return out, err
	}
	s := engine.ComputeStats(rows)
	return contract.Stats{From: from, To: to, Total: s.Total, ByUser: s.ByUser, ByCategory: s.ByCategory}, nil
}
