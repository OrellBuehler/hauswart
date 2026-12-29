package core

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// The task of a bill follows the bill: it is assigned to the person whose finance system the bill is in, and it names the
// creditor, amount and due date to the household.

const billTriggerType = "kept_bill"

type BillTaskInput struct {
	// ConnectionID is the connection (and so the person) the bill belongs to; the task is assigned to that person.
	ConnectionID string
	Kind         string
	OwnerID      string
	BillID       string
	Title        string
	DueDate      string
	// Status is open, overdue, paid or cancelled.
	Status string
	// AmountMinor is what is still to pay; nil for a bill without a fixed amount.
	AmountMinor *int64
	Currency    string
	URL         *string
}

// sourceFor is how a task or completion made from a connection of this kind is marked: the kind where it is a source.
func sourceFor(kind string, sources []string) string {
	if slices.Contains(sources, kind) {
		return kind
	}
	return contract.TaskSourceSystem
}

// UpsertFinanceBillTask keeps the task of one bill in step with the bill and answers what it did (created, updated,
// completed, reopened, unchanged or skipped) and the task. A paid bill completes the task unless a person settled it
// before; a bill that is open again takes that back, but never what a person recorded. A cancelled bill settles the task
// without a completion. Archived tasks are left alone and nothing is created for a bill that needs no paying.
func UpsertFinanceBillTask(c *app.Ctx, in BillTaskInput) (outcome string, taskID *string, err error) {
	ref := in.ConnectionID + ":" + in.BillID
	existing, err := db.Find[row.Task](c.DB, "WHERE external_source = ? AND external_ref = ?", contract.FinanceBillTaskSource, ref)
	if err != nil {
		return "", nil, err
	}
	trigger := contract.Trigger{V: 1, Type: billTriggerType, BillID: &in.BillID, DueDate: &in.DueDate, Status: &in.Status}
	// Stored system text is written in the base language of the app.
	description := ""
	var currency *string
	if in.AmountMinor != nil {
		currency = &in.Currency
		amount, err := money.FormatAmount(*in.AmountMinor, in.Currency)
		if err != nil {
			return "", nil, err
		}
		description = i18n.T("de", "finance_bill_task_description", i18n.Args{"amount": amount, "due": in.DueDate})
	}

	if existing == nil {
		if in.Status == "paid" || in.Status == "cancelled" {
			return "skipped", nil, nil
		}
		id, err := createTask(c, contract.CreateTaskRequest{
			Title: in.Title, DescriptionMd: description, Category: contract.TaskCategoryPayment, Priority: contract.TaskPriorityNormal,
			Trigger: trigger, AssignMode: contract.AssignModeFixed, AssigneeUserID: schema.Some(in.OwnerID), RotationOrder: []string{},
			RotationStrategy: contract.RotationStrategyAlternate, NotifyMode: contract.NotifyModeAssignee,
			Source:         sourceFor(in.Kind, contract.TaskSources),
			ExternalSource: schema.Some(contract.FinanceBillTaskSource), ExternalRef: schema.Some(ref),
			ExternalURL:       schema.Opt[string]{Set: true, V: in.URL},
			ExpectedCostMinor: schema.Maybe(in.AmountMinor), ExpectedCostCurrency: schema.Maybe(currency),
		}, nil)
		if err != nil {
			return "", nil, err
		}
		return "created", &id, nil
	}
	if existing.ArchivedAt != nil {
		return "skipped", &existing.ID, nil
	}

	outcome = "unchanged"
	source := sourceFor(in.Kind, contract.CompletionSources)
	const byProvider = "WHERE task_id = ? AND source = ? AND revoked_at IS NULL"
	done, err := db.Count[row.TaskCompletion](c.DB, byProvider, existing.ID, source)
	if err != nil {
		return "", nil, err
	}
	occurrence := "bill:" + in.BillID
	switch {
	case in.Status == "paid" && done == 0:
		settled, err := db.Count[row.TaskCompletion](c.DB, "WHERE task_id = ? AND occurrence_key = ? AND revoked_at IS NULL", existing.ID, occurrence)
		if err != nil {
			return "", nil, err
		}
		if settled == 0 {
			if _, _, _, err := CompleteTask(c, existing.ID, CompleteInput{Kind: contract.CompletionKindDone, Source: source, OccurrenceKey: &occurrence}); err != nil {
				return "", nil, err
			}
			outcome = "completed"
		}
	case (in.Status == "open" || in.Status == "overdue") && done > 0:
		if _, err := db.Update[row.TaskCompletion](c.DB, db.Set{"revoked_at": c.Instant(), "revoked_by": nil},
			byProvider, existing.ID, source); err != nil {
			return "", nil, err
		}
		outcome = "reopened"
	}

	stored, err := storedTrigger(*existing)
	if err != nil {
		return "", nil, err
	}
	changed := existing.Title != in.Title || existing.DescriptionMd != description || !same(existing.ExternalURL, in.URL) ||
		stored.Type != billTriggerType || !same(stored.BillID, &in.BillID) || !same(stored.DueDate, &in.DueDate) ||
		!same(stored.Status, &in.Status) || !same(existing.ExpectedCostMinor, in.AmountMinor) || !same(existing.ExpectedCostCurrency, currency)
	switch {
	case changed:
		err = updateTask(c, existing.ID, contract.UpdateTaskRequest{
			Title: &in.Title, DescriptionMd: &description, ExternalURL: schema.Opt[string]{Set: true, V: in.URL}, Trigger: &trigger,
			ExpectedCostMinor: schema.Opt[int64]{Set: true, V: in.AmountMinor}, ExpectedCostCurrency: schema.Opt[string]{Set: true, V: currency},
		})
		if outcome == "unchanged" {
			outcome = "updated"
		}
	case outcome != "unchanged":
		_, err = evaluateTask(c, existing.ID)
	}
	if err != nil {
		return "", nil, err
	}
	return outcome, &existing.ID, nil
}

type BillTaskRef struct {
	TaskID, BillID, Status, DueDate string
	UpdatedAt                       dates.Instant
}

// billTasks is the tasks that are not archived and follow bills, of one connection or with "" of all.
func billTasks(c *app.Ctx, connectionID string) ([]row.Task, error) {
	prefix := "%"
	if connectionID != "" {
		prefix = connectionID + ":%"
	}
	return db.List[row.Task](c.DB, "WHERE external_source = ? AND external_ref LIKE ? AND archived_at IS NULL",
		contract.FinanceBillTaskSource, prefix)
}

// ActiveBillTasks is the active tasks that follow bills of this connection.
func ActiveBillTasks(c *app.Ctx, connectionID string) ([]BillTaskRef, error) {
	tasks, err := billTasks(c, connectionID)
	if err != nil {
		return nil, err
	}
	out := []BillTaskRef{}
	for _, t := range tasks {
		trigger, err := storedTrigger(t)
		if err != nil {
			return nil, err
		}
		if trigger.Type == billTriggerType {
			out = append(out, BillTaskRef{TaskID: t.ID, BillID: (*t.ExternalRef)[len(connectionID)+1:],
				Status: or(trigger.Status, ""), DueDate: or(trigger.DueDate, ""), UpdatedAt: t.UpdatedAt})
		}
	}
	return out, nil
}

const finishedBillTaskMS = 90 * 86_400_000

// ArchiveSettledBillTasks archives the tasks of bills that are long paid or cancelled, and those of a connection that no
// longer exists. It returns how many.
func ArchiveSettledBillTasks(c *app.Ctx) (archived int64, err error) {
	ids, err := db.Query[string](c.DB, "SELECT id FROM connections")
	if err != nil {
		return 0, err
	}
	tasks, err := billTasks(c, "")
	if err != nil {
		return 0, err
	}
	for _, t := range tasks {
		trigger, err := storedTrigger(t)
		if err != nil {
			return archived, err
		}
		connectionID, _, _ := strings.Cut(or(t.ExternalRef, ""), ":")
		settled := trigger.Type == billTriggerType && (or(trigger.Status, "") == "paid" || or(trigger.Status, "") == "cancelled")
		if (settled && c.Now-int64(t.UpdatedAt) > finishedBillTaskMS) || !slices.Contains(ids, connectionID) {
			if err := updateTask(c, t.ID, contract.UpdateTaskRequest{Archived: ptr(true)}); err != nil {
				return archived, err
			}
			archived++
		}
	}
	return archived, nil
}

// HideForeignBillURLs takes the address in the finance system off the bill tasks of other people than the caller: the
// task is for the household, where the bill lives in somebody's finance app is not.
func HideForeignBillURLs(c *app.Ctx, tasks ...*contract.Task) error {
	var own []string
	for _, t := range tasks {
		if or(t.ExternalSource, "") != contract.FinanceBillTaskSource {
			continue
		}
		if own == nil {
			ids, err := db.Query[string](c.DB, "SELECT id FROM connections WHERE user_id = ?", c.UserID())
			if err != nil {
				return err
			}
			own = ids
		}
		if connectionID, _, _ := strings.Cut(or(t.ExternalRef, ""), ":"); !slices.Contains(own, connectionID) {
			t.ExternalURL = nil
		}
	}
	return nil
}
