package engine

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

type step struct {
	Every int64  `json:"every"`
	Unit  string `json:"unit"`
}

type crossing struct {
	Target    float64  `json:"target"`
	Direction string   `json:"direction"`
	Current   *float64 `json:"current"`
}

type rotation struct {
	Rotation
	AssigneeUserID *string `json:"assigneeUserId"`
}

func (r rotation) assignees(completions []Completion, effort map[string]float64) []string {
	if len(r.AssigneeUserIDs) == 0 && r.AssigneeUserID != nil {
		r.AssigneeUserIDs = []string{*r.AssigneeUserID}
	}
	return r.Assignees(completions, effort)
}

type upcomingInput struct {
	TaskID string `json:"taskId"`
	Title  string `json:"title"`
	Due    Due    `json:"due"`
	Preps  []struct {
		ID    string  `json:"id"`
		Label *string `json:"label"`
		State string  `json:"state"`
	} `json:"preps"`
}

type upcomingOutput struct {
	TaskID    string  `json:"taskId"`
	Title     string  `json:"title"`
	Due       Due     `json:"due"`
	Date      *string `json:"date"`
	Estimated bool    `json:"estimated"`
}

// The evaluators of the single triggers take what Evaluate passes on.
func one(trigger Trigger, in Input) Due {
	in.Trigger = trigger
	in.SnoozedUntil = nil
	return Evaluate(in)
}

func TestAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/engine.json.gz", map[string]any{
		"evaluateTask":           Evaluate,
		"evaluateInterval":       one,
		"evaluateCalendar":       one,
		"evaluateCounterDelta":   one,
		"evaluateHaCalendar":     one,
		"evaluateKeptBill":       one,
		"evaluateMinPerPeriod":   one,
		"evaluateOneOff":         one,
		"evaluateStateCondition": one,
		"evaluateWarranty":       one,
		"addInterval":            AddInterval,
		"monthInRange":           MonthInRange,
		"nextFrom": func(t Trigger, base string) map[string]any {
			date, seasonal := nextFrom(&t, base)
			return map[string]any{"date": date, "seasonal": seasonal}
		},
		"calendarOccurrences": func(t Trigger, from, to string) []string {
			out := []string{}
			for _, d := range CalendarOccurrences(&t, to) {
				if d >= from {
					out = append(out, d)
				}
			}
			return out
		},
		"detectCounterReset": func(before, after any, minDrop float64) bool {
			a, ok1 := before.(float64)
			b, ok2 := after.(float64)
			return ok1 && ok2 && CounterReset(a, b, minDrop)
		},
		"estimateCrossing": func(samples []Sample, c crossing, today, tz string, windows []int) *Estimate {
			if windows == nil {
				windows = estimateWindows
			}
			return estimateCrossing(samples, c.Target, c.Direction == "up", c.Current, today, tz, windows)
		},
		"estimateFromCompletions": estimateFromCompletions,
		"evalPredicate": func(s Signal, op string, value any) any {
			holds, unavailable := s.Holds(op, value)
			if unavailable {
				return "unavailable"
			}
			return holds
		},
		"haCalendarKey": func(t Trigger) string { return ExternalKey(*t.EntityID, t.SummaryMatch) },
		"periodBounds": func(period, date string) map[string]string {
			start, end := periodBounds(period, date)
			return map[string]string{"start": start, "end": end}
		},
		"prepState": func(in struct {
			Due         Due               `json:"due"`
			Prep        Prep              `json:"prep"`
			Completions []string          `json:"prepCompletions"`
			Signals     map[string]Signal `json:"signals"`
			Today       string            `json:"today"`
		}) string {
			return PrepState(in.Due, in.Prep, in.Completions, in.Signals, in.Today)
		},
		"orderNowItems": OrderNow,
		"duePeriodOf": func(d Due, today string) *string {
			if period := DuePeriod(d, today); period != "" {
				return &period
			}
			return nil
		},
		"shownDate":           ShownDate,
		"shownDateIsEstimate": ShownIsEstimate,
		"computeStats":        ComputeStats,
		"currentAssignees":    rotation.assignees,
		"nextAssignee": func(r rotation, completions []Completion, effort map[string]float64) *string {
			if ids := r.assignees(completions, effort); len(ids) > 0 {
				return &ids[0]
			}
			return nil
		},
		"buildUpcoming": func(items []upcomingInput, today string, horizon int) map[string]any {
			var in []UpcomingItem[struct{}]
			preps := []PrepItem{}
			for _, i := range items {
				for _, p := range i.Preps {
					if p.State == "now" {
						preps = append(preps, PrepItem{i.TaskID, i.Title, p.ID, p.Label, p.State, ShownDate(i.Due)})
					}
				}
				in = append(in, UpcomingItem[struct{}]{TaskID: i.TaskID, Title: i.Title, Due: i.Due})
			}
			u := SortUpcoming(in, today, horizon)
			SortPreparations(preps)
			out := map[string]any{"preparations": preps}
			for name, list := range map[string][]UpcomingItem[struct{}]{"overdue": u.Overdue, "today": u.Today,
				"thisWeek": u.ThisWeek, "later": u.Later, "signalBased": u.SignalBased} {
				items := []upcomingOutput{}
				for _, i := range list {
					items = append(items, upcomingOutput{i.TaskID, i.Title, i.Due, i.Date, i.Estimated})
				}
				out[name] = items
			}
			return out
		},
	}, "intervalAt")
}
