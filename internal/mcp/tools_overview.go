package mcp

import (
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

var whoami = &tool{
	name:        "whoami",
	title:       "Who am I",
	description: "The user this token acts as, the token's scopes, and the household (name, time zone, currency, today's date, the exchange rates last used for other currencies). Call it first when you need today's date in the household's time zone or to know whether writes are allowed.",
	mode:        reading,
	run: handle(func(s *session, _ struct{}) (result, error) {
		me, err := get(s, contract.OpAuthMe, nil)
		if err != nil {
			return result{}, err
		}
		household, err := get(s, contract.OpHouseholdGet, nil)
		if err != nil {
			return result{}, err
		}
		rates, err := get(s, contract.OpCostsExchangeRates, nil)
		if err != nil {
			return result{}, err
		}
		name := me.User.Username
		if me.User.DisplayName != nil {
			name = *me.User.DisplayName
		}
		access := "Read-only."
		if slices.Contains(me.Scopes, "write") {
			access = "Can read and write."
		}
		var exchange any
		if len(rates.Items) > 0 {
			exchange = rows(rates.Items, func(r contract.ExchangeRatesItem) string {
				return "1 " + r.Currency + " = " + r.Rate + " " + rates.BaseCurrency + " (" + r.Date + ")"
			})
		}
		return result{
			summary: name + " (" + me.User.Role + "), " + household.Name + ", today is " + s.today() + ". " + access,
			data: row{
				{"user", row{{"id", me.User.ID}, {"username", me.User.Username}, {"displayName", me.User.DisplayName}, {"role", me.User.Role}}},
				{"scopes", me.Scopes},
				{"household", row{
					{"name", household.Name},
					{"timezone", household.Timezone},
					{"currency", household.Currency},
					{"handoverDate", household.HandoverDate},
					{"dueSoonDays", household.Settings.DueSoonDays},
					{"exchangeRates", exchange},
				}},
				{"today", s.today()},
			},
		}, nil
	}),
}

// dashboardAssignees are the people of a dashboard entry: ids, and the names of those that are known.
func dashboardAssignees(t contract.DashboardTask) (ids, names []string) {
	ids = t.AssigneeUserIDs
	if ids == nil && t.AssigneeUserID != nil && *t.AssigneeUserID != "" {
		ids = []string{*t.AssigneeUserID}
	}
	// The names are those of the ids that are known people, in order: only a full set can be paired up.
	switch {
	case t.AssigneeNames != nil && len(t.AssigneeNames) == len(ids):
		return ids, t.AssigneeNames
	case len(ids) > 0 && t.AssigneeName != nil:
		return ids, []string{*t.AssigneeName}
	}
	return ids, nil
}

func dashboardTaskRow(t contract.DashboardTask) row {
	var priority, steps any
	if t.Priority != "normal" {
		priority = t.Priority
	}
	if t.StepCount != nil {
		steps = count(*t.StepCount)
	}
	_, names := dashboardAssignees(t)
	return row{
		{"id", t.TaskID},
		{"title", t.Title},
		{"category", t.Category},
		{"priority", priority},
		{"status", t.Status},
		{"date", t.Date},
		{"estimated", flag(t.Estimated)},
		{"progress", t.Progress},
		{"asset", t.AssetName},
		{"openNotes", count(t.OpenNoteCount)},
		{"steps", steps},
		{"appointment", appointmentRef(t.NextAppointment)},
		{"room", t.RoomName},
		{"assignee", assigneeText(names)},
	}
}

var listUpcoming = &tool{
	name:        "list_upcoming",
	title:       "List upcoming tasks",
	description: "What needs doing: tasks grouped as overdue, today, thisWeek, later (next 60 days) and signalBased (no date, driven by a sensor), plus preparations that are due to start and, household-wide, openDefects (by deadline), expiringWarranties and orderNow (spare parts to order). Start here for 'what is due', 'what should I do today/this week'. horizon: today = overdue + today, week (default) = also this week, all = also later and signal-based. mine: only tasks currently assigned to the token's user (a task shared by several people counts for each of them). Each task has an id for get_task / complete_task.",
	mode:        reading,
	input: fields{
		{"horizon", enum("today", "week", "all").def("week")},
		{"mine", boolean().def(false)},
	},
	run: handle(func(s *session, in struct {
		Horizon string `json:"horizon"`
		Mine    bool   `json:"mine"`
	}) (result, error) {
		dash, err := get(s, contract.OpDashboard, nil)
		if err != nil {
			return result{}, err
		}
		keep := func(t contract.DashboardTask) bool {
			ids, _ := dashboardAssignees(t)
			return !in.Mine || slices.Contains(ids, s.me.ID)
		}
		buckets := []struct {
			name  string
			tasks []contract.DashboardTask
		}{
			{"overdue", dash.Upcoming.Overdue},
			{"today", dash.Upcoming.Today},
			{"thisWeek", dash.Upcoming.ThisWeek},
			{"later", dash.Upcoming.Later},
			{"signalBased", dash.Upcoming.SignalBased},
		}
		buckets = buckets[:map[string]int{"today": 2, "week": 3, "all": 5}[in.Horizon]]
		data := row{{"asOf", dash.Today}}
		total, mine := 0, map[string]bool{}
		var counts []string
		for _, b := range buckets {
			list := []row{}
			for _, t := range b.tasks {
				if keep(t) {
					mine[t.TaskID] = true
					list = append(list, dashboardTaskRow(t))
				}
			}
			total += len(list)
			counts = append(counts, strconv.Itoa(len(list))+" "+b.name)
			data = append(data, entry{b.name, list})
		}
		preparations := slices.DeleteFunc(dash.Preparations, func(p contract.DashboardPreparation) bool {
			return in.Mine && !mine[p.TaskID]
		})
		var attention []string
		if n := len(dash.OpenDefects); n > 0 {
			attention = append(attention, plural(n, "open defect"))
		}
		if n := len(dash.ExpiringWarranties); n > 0 {
			attention = append(attention, plural(n, "expiring warranty", "expiring warranties"))
		}
		if n := len(dash.OrderNow); n > 0 {
			attention = append(attention, strconv.Itoa(n)+" to order")
		}
		summary := plural(total, "task") + " (" + strings.Join(counts, ", ") + ") as of " + dash.Today
		if in.Mine {
			summary += " for you"
		}
		summary += "."
		if len(attention) > 0 {
			summary += " Also: " + strings.Join(attention, ", ") + "."
		}
		return result{summary: summary, data: append(data,
			entry{"openDefects", rows(dash.OpenDefects, func(d contract.DashboardDefect) row {
				return row{{"id", d.ID}, {"title", d.Title}, {"number", d.Number}, {"status", d.Status}, {"severity", d.Severity},
					{"deadline", d.Date}, {"room", d.RoomName}, {"asset", d.AssetName}}
			})},
			entry{"expiringWarranties", rows(dash.ExpiringWarranties, func(w contract.DashboardWarranty) row {
				return row{{"assetId", w.AssetID}, {"asset", w.Title}, {"until", w.Date}, {"status", w.Status}, {"daysLeft", w.DaysLeft}}
			})},
			entry{"orderNow", rows(dash.OrderNow, func(i contract.OrderNowItem) row {
				return row{{"part", i.PartName}, {"task", i.TaskTitle}, {"quantity", i.Quantity}, {"orderBy", i.OrderBy}, {"late", flag(i.Late)}}
			})},
			entry{"preparations", rows(preparations, func(p contract.DashboardPreparation) row {
				return row{{"taskId", p.TaskID}, {"task", p.TaskTitle}, {"title", p.Title}, {"state", p.State}, {"date", p.Date}}
			})},
		)}, nil
	}),
}
