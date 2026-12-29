package mcp

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// What several tool groups show of a task, a completion and an asset.

// count is a number that says nothing when it is zero.
func count[N int | int64 | float64](n N) any {
	if n == 0 {
		return nil
	}
	return n
}

// flag is shown only when it is set.
func flag(b bool) any {
	if b {
		return true
	}
	return nil
}

// assigneeText is everyone a task is the responsibility of as one text.
func assigneeText(names []string) any {
	if len(names) == 0 {
		return nil
	}
	return strings.Join(names, ", ")
}

// describeWhen is "ok, due 2026-11-06", "ok, estimated 2026-11-06" or, when a counter is expected to get there before
// its hard time limit, both.
func describeWhen(status string, due *string, dueKind string, estimate *contract.Estimate) string {
	limit := due != nil && *due != ""
	switch {
	case dueKind == "estimated" && estimate != nil:
		out := status + ", estimated " + estimate.Date
		if limit {
			out += ", at the latest " + *due
		}
		return out
	case limit:
		return status + ", due " + *due
	case estimate != nil:
		return status + ", estimated " + estimate.Date
	}
	return status
}

func appointmentRef(next *contract.NextAppointment) any {
	if next == nil {
		return nil
	}
	var at any = next.StartDate
	if next.StartsAt != nil {
		at = next.StartsAt
	}
	return row{{"id", next.ID}, {"at", at}}
}

func currentAssignees(state *contract.TaskState) []string {
	switch {
	case state == nil:
		return nil
	case state.CurrentAssigneeUserIDs != nil:
		return state.CurrentAssigneeUserIDs
	case state.CurrentAssigneeUserID != nil && *state.CurrentAssigneeUserID != "":
		return []string{*state.CurrentAssigneeUserID}
	}
	return nil
}

func taskRow(t contract.Task, users map[string]string) row {
	var status, due, dueKind, estimate, progress, missed any
	if s := t.State; s != nil {
		status, due, progress, missed = s.Status, s.DueDate, s.Progress, count(s.MissedCount)
		if s.DueKind != "exact" {
			dueKind = s.DueKind
		}
		if s.Estimate != nil {
			estimate = s.Estimate.Date
		}
	}
	var priority, steps any
	if t.Priority != "normal" {
		priority = t.Priority
	}
	if t.StepCount != nil {
		steps = count(*t.StepCount)
	}
	var names []string
	for _, id := range currentAssignees(t.State) {
		if name, ok := users[id]; ok {
			names = append(names, name)
		} else {
			names = append(names, id)
		}
	}
	return row{
		{"id", t.ID},
		{"title", t.Title},
		{"category", t.Category},
		{"priority", priority},
		{"status", status},
		{"due", due},
		{"dueKind", dueKind},
		{"estimate", estimate},
		{"progress", progress},
		{"missed", missed},
		{"schedule", describeTrigger(t.Trigger)},
		{"asset", t.AssetName},
		{"assetId", t.AssetID},
		{"openNotes", count(t.OpenNoteCount)},
		{"steps", steps},
		{"appointment", appointmentRef(t.NextAppointment)},
		{"room", t.RoomName},
		{"assignee", assigneeText(names)},
		{"effortMinutes", t.EffortMinutes},
		{"expectedCost", priceText(t.ExpectedCostMinor, t.ExpectedCostCurrency)},
		{"snoozedUntil", t.SnoozedUntil},
		{"archived", flag(t.ArchivedAt != nil)},
	}
}

func completionRow(c contract.Completion) row {
	return row{
		{"id", c.ID},
		{"kind", c.Kind},
		{"date", c.CompletedDate},
		{"by", c.UserName},
		{"source", c.Source},
		{"note", c.Note},
		{"revoked", flag(c.RevokedAt != nil)},
	}
}

func assetRow(a contract.Asset) row {
	return row{
		{"id", a.ID},
		{"kind", a.Kind},
		{"name", a.Name},
		{"room", a.RoomName},
		{"roomId", a.RoomID},
		// Accessories only: the vehicle the asset belongs to.
		{"vehicle", a.ParentAssetName},
		{"vehicleId", a.ParentAssetID},
		{"category", a.Category},
		{"manufacturer", a.Manufacturer},
		{"model", a.Model},
		{"warrantyUntil", a.WarrantyUntil},
		{"warrantyExtendedUntil", a.WarrantyExtendedUntil},
		{"archived", flag(a.ArchivedAt != nil)},
	}
}

// with adds members as a spread does in JavaScript: a member that is there already keeps its place and takes the new
// value.
func (r row) with(more ...entry) row {
	for _, e := range more {
		if i := slices.IndexFunc(r, func(x entry) bool { return x.key == e.key }); i >= 0 {
			r[i].value = e.value
			continue
		}
		r = append(r, e)
	}
	return r
}

// rows is a list of a result: every item through fn.
func rows[T, R any](items []T, fn func(T) R) []R {
	out := make([]R, len(items))
	for i, item := range items {
		out[i] = fn(item)
	}
	return out
}
