package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/row"
)

type BillTaskInput struct {
	// ConnectionID is the connection (and so the person) the bill belongs to; the task is assigned to that person.
	ConnectionID string
	Kind         string
	OwnerID      string
	BillID       string
	Title        string
	DueDate      string
	Status       string
	// AmountMinor is what is still to pay; nil for a bill without a fixed amount.
	AmountMinor *int64
	Currency    string
	URL         *string
}

type BillTaskRef struct {
	TaskID, BillID, Status, DueDate string
	UpdatedAt                       dates.Instant
}

func ActiveBillTasks(c *app.Ctx, connectionID string) ([]BillTaskRef, error) {
	panic("not ported: finance/bill-tasks.ts")
}
func ArchiveBillTask(c *app.Ctx, taskID string) (contract.Task, error) {
	panic("not ported: finance/bill-tasks.ts")
}
func ArchiveSettledBillTasks(c *app.Ctx) (int64, error) { panic("not ported: finance/bill-tasks.ts") }

// UpsertFinanceBillTask answers created, updated, completed, reopened, unchanged or skipped, and the task.
func UpsertFinanceBillTask(c *app.Ctx, in BillTaskInput) (outcome string, taskID *string, err error) {
	panic("not ported: finance/bill-tasks.ts")
}

// TiedOrigin is where a cost entry came from.
type TiedOrigin struct {
	ConnectionID string
	Ref          string
	URL          *string
}

// claimSuggestion takes a waiting link or cost suggestion for an entry that is being made by hand.
func claimSuggestion(c *app.Ctx, userID *string, suggestionID string, amountMinor int64, currency string, createdBy *string) (TiedOrigin, error) {
	panic("not ported: finance/links.ts")
}
func isTiedTo(c *app.Ctx, userID, suggestionID, entryID string) (bool, error) {
	panic("not ported: finance/links.ts")
}

// linkWaitingOffer offers to link the new entry with a transaction that waits; nil when none fits.
func linkWaitingOffer(c *app.Ctx, entry row.CostEntry) (*row.FinanceSuggestion, error) {
	panic("not ported: finance/links.ts")
}
func tieSuggestion(c *app.Ctx, suggestionID, entryID string) error {
	panic("not ported: finance/links.ts")
}

type AcceptedSuggestion struct {
	Row row.FinanceSuggestion
	// Type is cost, asset or task.
	Type, ID string
}

func AcceptSuggestion(c *app.Ctx, userID, id string, body contract.AcceptFinanceSuggestionRequest) (AcceptedSuggestion, error) {
	panic("not ported: finance/suggestions.ts")
}
func DiscardSuggestion(c *app.Ctx, id string) error { panic("not ported: finance/suggestions.ts") }

type SuggestionInput struct {
	ConnectionID, UserID, Kind, ProviderRef string
	Payload                                 any
	BillRefs                                []string
	// Status is pending when it is "".
	Status string
}

func RecordSuggestion(c *app.Ctx, in SuggestionInput) (s row.FinanceSuggestion, created bool, err error) {
	panic("not ported: finance/suggestions.ts")
}
func SuggestionsCoveringBill(c *app.Ctx, connectionID, billRef string) ([]row.FinanceSuggestion, error) {
	panic("not ported: finance/suggestions.ts")
}

// HideForeignBillURLs takes the address in the finance system off the bill tasks of other people than the caller.
func HideForeignBillURLs(c *app.Ctx, tasks ...*contract.Task) error {
	panic("not ported: finance/bill-tasks.ts billUrlVisibility")
}
func countPendingSuggestions(c *app.Ctx, userID string) (int64, error) {
	panic("not ported: finance/suggestions.ts")
}
