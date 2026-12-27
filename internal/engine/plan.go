package engine

import (
	"cmp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// ShownDate is the date a task is shown with in lists and sentences, nil without one. Usually the due date. A counter
// task with a time limit (`orEvery`) that is expected to reach its counter before the limit has both: the due date stays
// the hard limit (it is what the status, the notifications and the iCal feed are about) and the estimate carries the
// earlier guess, which is the date shown, marked as a guess.
func ShownDate(d Due) *string {
	if d.Estimate != nil && (d.DueKind == "estimated" || d.DueDate == nil) {
		return &d.Estimate.Date
	}
	return d.DueDate
}

// ShownIsEstimate says whether ShownDate is a guess and not a date somebody or something fixed.
func ShownIsEstimate(d Due) bool {
	return ShownDate(d) != nil && (d.DueKind == "estimated" || d.DueDate == nil)
}

// Rotation says who is responsible for a task.
type Rotation struct {
	// Mode is none, fixed or rotate.
	Mode string `json:"mode"`
	// AssigneeUserIDs are responsible in fixed mode, jointly.
	AssigneeUserIDs []string `json:"assigneeUserIds"`
	Order           []string `json:"rotationOrder"`
	// Strategy is alternate or fair.
	Strategy string `json:"strategy"`
}

func unique(ids []string) []string {
	out := []string{}
	for _, id := range ids {
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// Assignees is everyone who is responsible right now: the fixed assignees together, the one person whose turn it is in a
// rotation, or nobody. The effort (of the last 90 days) is by user.
func (r Rotation) Assignees(completions []Completion, effort map[string]float64) []string {
	switch r.Mode {
	case "none":
		return []string{}
	case "fixed":
		return unique(r.AssigneeUserIDs)
	}
	order := unique(r.Order)
	if len(order) == 0 {
		return order
	}
	candidates := order
	if r.Strategy == "fair" {
		lowest := effort[slices.MinFunc(order, func(a, b string) int { return cmp.Compare(effort[a], effort[b]) })]
		candidates = slices.DeleteFunc(slices.Clone(order), func(id string) bool { return effort[id] != lowest })
	}
	last := -1
	var best *Completion
	for i := range completions {
		c := &completions[i]
		if c.Kind != "done" || c.UserID == nil || !slices.Contains(order, *c.UserID) {
			continue
		}
		if best == nil || c.CompletedAt > best.CompletedAt {
			best, last = c, slices.Index(order, *c.UserID)
		}
	}
	for step := 1; step <= len(order); step++ {
		if id := order[(last+step+len(order))%len(order)]; slices.Contains(candidates, id) {
			return []string{id}
		}
	}
	return order[:1]
}

// Prep is something to do before a task is due.
type Prep struct {
	LeadDays  *int64              `json:"leadDays"`
	LeadValue *contract.LeadValue `json:"leadValue"`
	// Kind is generic or order_part.
	Kind      string `json:"kind"`
	PartStock *int64 `json:"partStock"`
	Qty       *int64 `json:"qty"`
}

// PrepState is not_yet, now, done or in_stock_skip. The completions are occurrence keys.
func PrepState(due Due, prep Prep, completions []string, signals map[string]Signal, today string) string {
	if slices.Contains(completions, due.OccurrenceKey) {
		return "done"
	}
	if prep.Kind == "order_part" && prep.PartStock != nil && *prep.PartStock >= quantity(prep.Qty) {
		return "in_stock_skip"
	}
	if v := prep.LeadValue; v != nil {
		if s, ok := signals[v.EntityID]; ok {
			if holds, _ := s.Holds(v.Op, v.Value); holds {
				return "now"
			}
		}
	}
	lead := prep.LeadDays
	if lead == nil && prep.LeadValue == nil {
		lead = new(int64)
	}
	if date := ShownDate(due); date != nil && lead != nil && today >= dates.AddDays(*date, -int(*lead)) {
		return "now"
	}
	return "not_yet"
}

func quantity(qty *int64) int64 {
	if qty == nil {
		return 1
	}
	return *qty
}

type OrderPart struct {
	ID           string `json:"id"`
	Stock        int64  `json:"stock"`
	MinStock     int64  `json:"minStock"`
	LeadTimeDays int64  `json:"leadTimeDays"`
	Qty          *int64 `json:"qty"`
}

type OrderTask struct {
	TaskID string      `json:"taskId"`
	Due    Due         `json:"due"`
	Parts  []OrderPart `json:"parts"`
}

type OrderItem struct {
	TaskID   string `json:"taskId"`
	PartID   string `json:"partId"`
	Quantity int64  `json:"quantity"`
	NeededBy string `json:"neededBy"`
	OrderBy  string `json:"orderBy"`
	Late     bool   `json:"late"`
}

// OrderNow are the parts to order today so that they are there when their task is due.
func OrderNow(tasks []OrderTask, today string) []OrderItem {
	items := []OrderItem{}
	for _, t := range tasks {
		needed := ShownDate(t.Due)
		if needed == nil {
			continue
		}
		for _, p := range t.Parts {
			n := quantity(p.Qty) + p.MinStock - p.Stock
			by := dates.AddDays(*needed, -int(p.LeadTimeDays))
			if n > 0 && today >= by {
				items = append(items, OrderItem{t.TaskID, p.ID, n, *needed, by, today > by})
			}
		}
	}
	slices.SortStableFunc(items, func(a, b OrderItem) int {
		return cmp.Or(strings.Compare(a.OrderBy, b.OrderBy), strings.Compare(a.TaskID, b.TaskID), strings.Compare(a.PartID, b.PartID))
	})
	return items
}

// UpcomingItem is a task with the date it is shown with; Ref is the caller's own.
type UpcomingItem[T any] struct {
	Task      T
	TaskID    string
	Title     string
	Due       Due
	Date      *string
	Estimated bool
}

type Upcoming[T any] struct{ Overdue, Today, ThisWeek, Later, SignalBased []UpcomingItem[T] }

func text(p *string, missing string) string {
	if p == nil {
		return missing
	}
	return *p
}

// DuePeriod is which day a task belongs to, by the date it is shown with: the bucket of the dashboard and the `due` filter
// of the list, or "later". Empty for a snoozed task and one without a date.
func DuePeriod(d Due, today string) string {
	date := text(ShownDate(d), "")
	switch {
	case d.Status == "snoozed" || date == "":
		return ""
	// A guess that has passed is not late: it is a reason to look today.
	case date < today && !ShownIsEstimate(d):
		return "overdue"
	case date <= today:
		return "today"
	case date <= dates.ISOWeekEnd(today):
		return "thisWeek"
	}
	return "later"
}

// SortUpcoming puts the tasks where the dashboard shows them; what is after the horizon or snoozed is left out.
func SortUpcoming[T any](items []UpcomingItem[T], today string, horizonDays int) Upcoming[T] {
	out := Upcoming[T]{[]UpcomingItem[T]{}, []UpcomingItem[T]{}, []UpcomingItem[T]{}, []UpcomingItem[T]{}, []UpcomingItem[T]{}}
	horizon := dates.AddDays(today, horizonDays)
	for _, item := range items {
		if item.Due.Status == "snoozed" {
			continue
		}
		item.Date, item.Estimated = ShownDate(item.Due), ShownIsEstimate(item.Due)
		var list *[]UpcomingItem[T]
		switch DuePeriod(item.Due, today) {
		case "overdue":
			list = &out.Overdue
		case "today":
			list = &out.Today
		case "thisWeek":
			list = &out.ThisWeek
		case "later":
			list = &out.Later
		default:
			if item.Due.Progress == nil && item.Due.Status != "unknown" {
				continue
			}
			list = &out.SignalBased
		}
		if text(item.Date, "") > horizon {
			continue
		}
		*list = append(*list, item)
	}
	for _, list := range [][]UpcomingItem[T]{out.Overdue, out.Today, out.ThisWeek, out.Later, out.SignalBased} {
		slices.SortStableFunc(list, func(a, b UpcomingItem[T]) int {
			estimated := 0
			if a.Estimated != b.Estimated {
				estimated = 1
				if b.Estimated {
					estimated = -1
				}
			}
			return cmp.Or(strings.Compare(text(a.Date, ""), text(b.Date, "")), estimated, strings.Compare(a.Title, b.Title),
				strings.Compare(a.TaskID, b.TaskID))
		})
	}
	return out
}

// PrepItem is something to do now for a task that is coming up.
type PrepItem struct {
	TaskID string  `json:"taskId"`
	Title  string  `json:"title"`
	PrepID string  `json:"prepId"`
	Label  *string `json:"label"`
	State  string  `json:"state"`
	// Date is the one the task is shown with.
	Date *string `json:"date"`
}

func SortPreparations(items []PrepItem) {
	slices.SortStableFunc(items, func(a, b PrepItem) int {
		return cmp.Or(strings.Compare(text(a.Date, "9999-99-99"), text(b.Date, "9999-99-99")), strings.Compare(a.Title, b.Title),
			strings.Compare(a.PrepID, b.PrepID))
	})
}

// Keys of a completion without a person or a category in the statistics.
const (
	Unassigned    = "_unassigned"
	Uncategorized = "_uncategorized"
)

type StatsCompletion struct {
	UserID              *string `json:"userId"`
	Kind                string  `json:"kind"`
	Category            *string `json:"category"`
	CompletedDate       string  `json:"completedDate"`
	DueDateAtCompletion *string `json:"dueDateAtCompletion"`
}

type Stats struct {
	Total      contract.GroupStats            `json:"total"`
	ByUser     map[string]contract.GroupStats `json:"byUser"`
	ByCategory map[string]contract.GroupStats `json:"byCategory"`
}

func count(g contract.GroupStats, c StatsCompletion) contract.GroupStats {
	if c.Kind == "skipped" {
		g.Skipped++
		return g
	}
	g.Done++
	if c.DueDateAtCompletion != nil && *c.DueDateAtCompletion != "" {
		g.Measurable++
		if c.CompletedDate <= *c.DueDateAtCompletion {
			g.OnTime++
		}
		share := float64(g.OnTime) / float64(g.Measurable)
		g.OnTimeShare = &share
	}
	return g
}

func ComputeStats(completions []StatsCompletion) Stats {
	s := Stats{ByUser: map[string]contract.GroupStats{}, ByCategory: map[string]contract.GroupStats{}}
	for _, c := range completions {
		user, category := text(c.UserID, Unassigned), text(c.Category, Uncategorized)
		s.Total = count(s.Total, c)
		s.ByUser[user] = count(s.ByUser[user], c)
		s.ByCategory[category] = count(s.ByCategory[category], c)
	}
	return s
}
