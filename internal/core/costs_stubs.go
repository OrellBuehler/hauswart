package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/row"
)

// requireOpenCostBook is the book a request names; an unknown or archived one is a 400 on the field.
func requireOpenCostBook(c *app.Ctx, id, field string) (row.CostBook, error) {
	panic("not ported: costs/books.ts")
}

// OpenCostBookID is the id when the book is there and open, else nil (the default book).
func OpenCostBookID(c *app.Ctx, id *string) (*string, error) { panic("not ported: costs/books.ts") }
func FindCostBook(c *app.Ctx, id string) (*row.CostBook, error) {
	panic("not ported: costs/books.ts findCostBookRow")
}
func defaultCostBook(c *app.Ctx) (row.CostBook, error) { panic("not ported: costs/books.ts") }
func notifyBudgets(c *app.Ctx) (int64, error)          { panic("not ported: costs/budget-notifications.ts") }

// CostOrigin is where a booked entry came from. Source is "" for an entry made by hand and tied to a suggestion afterwards.
type CostOrigin struct {
	Source string
	TiedOrigin
}

type NewCost struct {
	contract.CreateCostRequest
	CreatedBy *string
	Origin    *CostOrigin
	// RecurrenceID and RecurrenceDate: the recurring cost that books it.
	RecurrenceID, RecurrenceDate *string
}

func CreateCost(c *app.Ctx, in NewCost) (contract.CostEntry, error) {
	panic("not ported: costs/costs.ts")
}

// UpdateCost: fuelLogID is set by the fuel log entry that owns the cost's amount, currency and date.
func UpdateCost(c *app.Ctx, id string, patch contract.UpdateCostRequest, fuelLogID *string) (contract.CostEntry, error) {
	panic("not ported: costs/costs.ts")
}
func DeleteCost(c *app.Ctx, id string) error { panic("not ported: costs/costs.ts") }
func flagCostsForReview(c *app.Ctx, ids []string) error {
	panic("not ported: costs/costs.ts flagForReview")
}

// groupBookIDs are the books people outside the household take part in.
func groupBookIDs(c *app.Ctx) (map[string]bool, error) { panic("not ported: costs/people.ts") }

// GroupEntrySpend is what the household's members bear of an entry of a group book, signed like the entry; never 0.
type GroupEntrySpend struct {
	ID, BookID, Date, Category      string
	AssetID, DefectID, ServiceLogID *string
	CountsAsExpense                 bool
	Deductible                      string
	SpendMinor                      int64
}

// groupBookSpend: where narrows cost_entries e (`e.asset_id = ?`), "" for all.
func groupBookSpend(c *app.Ctx, currency, where string, args ...any) ([]GroupEntrySpend, error) {
	panic("not ported: costs/spend.ts")
}

// costsOfSQL are two subqueries for a select list (total_minor, count): what the entries of the defect or service log
// entry whose id column is given come to; by is defect_id or service_log_id.
func costsOfSQL(by, idColumn string) string { panic("not ported: costs/totals.ts") }

// groupBookCostsOf is what the entries of group books add to a total, by the id of the defect or service log entry.
func groupBookCostsOf(c *app.Ctx, by string, ids []string) (map[string]int64, error) {
	panic("not ported: costs/totals.ts")
}

func costsYearToDate(c *app.Ctx) (contract.DashboardCosts, error) {
	panic("not ported: costs/summary.ts")
}
func dashboardBalances(c *app.Ctx, userID, role string) (*contract.DashboardBalances, error) {
	panic("not ported: costs/balances.ts")
}
func dashboardBudgetAlerts(c *app.Ctx) (*contract.DashboardBudgetAlerts, error) {
	panic("not ported: costs/budgets.ts")
}
func countReviewNeeded(c *app.Ctx) (int64, error) { panic("not ported: costs/costs.ts") }
