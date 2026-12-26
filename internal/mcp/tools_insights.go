package mcp

import (
	"fmt"
	"math"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func statsGroup(g contract.GroupStats) row {
	var share any
	if g.OnTimeShare != nil {
		share = math.Floor(*g.OnTimeShare*100 + 0.5)
	}
	return row{{"done", g.Done}, {"skipped", g.Skipped}, {"onTime", g.OnTime}, {"onTimeShare", share}}
}

var getStats = &tool{
	name:        "get_stats",
	title:       "Completion statistics",
	description: "Who did how much: tasks done and skipped, and the share done on time (percent), in total, per person and per category, by completion date. Default period: the last 90 days; at most 800 days.",
	mode:        reading,
	input: fields{
		{"from", date().opt().desc("First day, YYYY-MM-DD")},
		{"to", date().opt().desc("Last day, YYYY-MM-DD")},
	},
	run: handle(func(s *session, in struct {
		From *string `json:"from"`
		To   *string `json:"to"`
	}) (result, error) {
		stats, err := get(s, contract.OpStats, query{"from": in.From, "to": in.To})
		if err != nil {
			return result{}, err
		}
		users, err := s.users()
		if err != nil {
			return result{}, err
		}
		names := userNames(users)
		byUser := map[string]row{}
		for id, g := range stats.ByUser {
			name, ok := names[id]
			switch {
			case ok:
			case id == "_unassigned":
				name = "unassigned"
			default:
				name = id
			}
			byUser[name] = statsGroup(g)
		}
		byCategory := map[string]row{}
		for category, g := range stats.ByCategory {
			byCategory[category] = statsGroup(g)
		}
		return result{
			summary: plural(int(stats.Total.Done), "task") + " done and " + strconv.FormatInt(stats.Total.Skipped, 10) + " skipped from " + stats.From + " to " + stats.To + ".",
			data: row{{"from", stats.From}, {"to", stats.To}, {"total", statsGroup(stats.Total)}, {"byUser", byUser},
				{"byCategory", byCategory}},
		}, nil
	}),
}

// notificationText says what a notification says, from its message key's parameters.
func notificationText(n contract.Notification) string {
	p := func(name string) string {
		switch v := n.Params[name].(type) {
		case nil:
			if _, there := n.Params[name]; there {
				return "null"
			}
			return "undefined"
		case float64:
			return schema.Number(v)
		default:
			return fmt.Sprint(v)
		}
	}
	counted := func(name, one string, many ...string) string {
		number := math.NaN()
		if v, there := n.Params[name]; there {
			number = schema.ToNumber(v)
		}
		if number == 1 {
			return "1 " + one
		}
		word := one + "s"
		if len(many) > 0 {
			word = many[0]
		}
		return schema.Number(number) + " " + word
	}
	switch n.TitleKey {
	case "notification_prep":
		return "Prepare: " + p("prep") + " for \"" + p("title") + "\" (" + p("date") + ")"
	case "notification_due_soon":
		return "\"" + p("title") + "\" is due soon (" + p("date") + ")"
	case "notification_due":
		return "\"" + p("title") + "\" is due (" + p("date") + ")"
	case "notification_due_soon_notes":
		return "\"" + p("title") + "\" is due soon (" + p("date") + "); " + counted("notes", "open note")
	case "notification_due_notes":
		return "\"" + p("title") + "\" is due (" + p("date") + "); " + counted("notes", "open note")
	case "notification_overdue":
		return "\"" + p("title") + "\" has been overdue for " + counted("days", "day") + " (was due " + p("date") + ")"
	case "notification_digest":
		return "Today: " + p("overdue") + " overdue, " + p("due") + " due, " + p("soon") + " due soon"
	case "notification_info":
		return p("message")
	case "notification_comment":
		return p("author") + " commented on \"" + p("title") + "\""
	case "notification_hint":
		return p("asset") + ": " + p("title")
	case "notification_receipt_booked":
		return "Receipt booked: \"" + p("title") + "\""
	case "notification_receipt_booked_more":
		return "Receipt booked: \"" + p("title") + "\" and " + counted("more", "more entry", "more entries")
	case "notification_receipt_dismissed":
		return "The receipt uploaded on " + p("date") + " was not booked"
	case "notification_receipt_dismissed_reason":
		return "The receipt uploaded on " + p("date") + " was not booked: " + p("reason")
	case "notification_budget_warning":
		return "Budget \"" + p("name") + "\" is almost used up (" + p("percent") + "%)"
	case "notification_budget_exceeded":
		return "Budget \"" + p("name") + "\" is exceeded (" + p("percent") + "%)"
	case "notification_defect":
		return p("author") + " reported a defect: \"" + p("title") + "\""
	}
	return n.TitleKey
}

var listNotifications = &tool{
	name:        "list_notifications",
	title:       "List notifications",
	description: "The token user's notifications (reminders for due, overdue and soon-due tasks, preparations, the daily digest), newest first, as readable text. Read-only: mark_notifications_read marks them read.",
	mode:        reading,
	input: fields{
		{"unread", boolean().def(true).desc("Only unread ones; default true")},
		{"limit", integer().def(20)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Unread bool    `json:"unread"`
		Limit  int64   `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		q := query{"limit": in.Limit, "cursor": in.Cursor}
		what := "notification"
		if in.Unread {
			q["unread"], what = "true", "unread notification"
		}
		page, err := get(s, contract.OpNotificationsList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), what) + "." + moreHint(page.NextCursor),
			data: row{
				{"notifications", rows(page.Items, func(n contract.Notification) row {
					created := n.CreatedAt.ISO()
					return row{{"id", n.ID}, {"kind", n.Kind}, {"text", notificationText(n)}, {"taskId", n.TaskID},
						{"read", n.ReadAt != nil}, {"created", created[:min(10, len(created))]}}
				})},
				{"nextCursor", page.NextCursor},
			},
		}, nil
	}),
}

var markNotificationsRead = &tool{
	name:        "mark_notifications_read",
	title:       "Mark notifications read",
	description: "Marks the token user's notifications as read: those with the given ids (from list_notifications), or all of them without ids.",
	mode:        updating,
	input:       fields{{"ids", array(str()).opt()}},
	run: handle(func(s *session, in struct {
		IDs []string `json:"ids"`
	}) (result, error) {
		var updated int64
		if in.IDs == nil {
			r, err := get(s, contract.OpNotificationsReadAll, nil)
			if err != nil {
				return result{}, err
			}
			updated = r.Updated
		} else {
			for _, id := range in.IDs {
				if _, err := get(s, contract.OpNotificationsRead, nil, id); err != nil {
					return result{}, err
				}
			}
			updated = int64(len(in.IDs))
		}
		return result{summary: "Marked " + plural(int(updated), "notification") + " read.", data: row{{"updated", updated}}}, nil
	}),
}

var listCalendarTargets = &tool{
	name:        "list_calendar_targets",
	title:       "List calendar targets",
	description: "The calendars hauswart pushes appointments, due dates and deadlines into (the household's and the token user's own): which calendar, what goes in, whether the last sync worked (status and error code), when, and how many events hauswart keeps there. Read-only; adding, changing and syncing them is done in the web app.",
	mode:        reading,
	run: handle(func(s *session, _ struct{}) (result, error) {
		list, err := get(s, contract.OpCalendarTargetsList, nil)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(list.Items), "calendar target") + ".",
			data: row{{"targets", rows(list.Items, func(t contract.CalendarTarget) row {
				var create, update, remove any
				if c := t.Capabilities; c != nil {
					create, update, remove = c.Create, c.Update, c.Delete
				}
				return row{{"id", t.ID}, {"name", t.Name}, {"provider", t.Provider}, {"level", t.Level}, {"calendar", t.RemoteCalendarID},
					{"calendarName", t.RemoteName}, {"enabled", t.Enabled}, {"kinds", t.Config.Kinds}, {"status", t.Status},
					{"lastError", t.LastError}, {"lastOkAt", t.LastOkAt}, {"nextAttemptAt", t.NextAttemptAt}, {"events", t.EventCount},
					{"canCreate", create}, {"canUpdate", update}, {"canDelete", remove}}
			})}},
		}, nil
	}),
}
