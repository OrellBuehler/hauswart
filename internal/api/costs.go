package api

import (
	"net/http"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// yearOr is the year a query names, else the current one.
func yearOr(c *app.Ctx, year *int64) int64 {
	if year != nil {
		return *year
	}
	current, _, _ := dates.Parse(c.Today)
	return int64(current)
}

func init() {
	list(contract.OpCostsList, core.ListCosts)
	bind(contract.OpCostsCreate, func(r *Req[none, none, contract.CreateCostRequest]) (contract.CostEntry, error) {
		entry, replayed, err := core.RecordCost(r.Ctx, r.Body)
		if replayed {
			r.Status(http.StatusOK)
		}
		return entry, err
	})
	get(contract.OpCostsGet, core.GetCost)
	update(contract.OpCostsUpdate, func(c *app.Ctx, id string, patch contract.UpdateCostRequest) (contract.CostEntry, error) {
		return core.UpdateCost(c, id, patch, nil)
	})
	remove(contract.OpCostsDelete, core.DeleteCost)
	get(contract.OpCostsReview, core.ReviewCost)
	create(contract.OpCostsMoveToBook, core.MoveCostsToBook)
	bind(contract.OpCostsImport, func(r *Req[none, none, contract.CostImportRequest]) (contract.CostImportResult, error) {
		if err := auth.CostImports.Hit(r.User.ID); err != nil {
			return contract.CostImportResult{}, err
		}
		return core.ImportCosts(r.Call.R.Context(), r.Ctx, r.Body)
	})
	read(contract.OpCostsExchangeRates, core.ExchangeRates)
	list(contract.OpCostsRecentCategories, core.RecentCategories)
	list(contract.OpCostsSummary, func(c *app.Ctx, q contract.CostsSummaryQuery) (contract.CostsSummary, error) {
		return core.CostsSummary(c, yearOr(c, q.Year), q.AssetID, q.BookID, q.TagID)
	})
	list(contract.OpCostsBalances, func(c *app.Ctx, q contract.CostBalancesQuery) (out contract.CostBalances, err error) {
		named := q.BookID != nil && *q.BookID != ""
		switch {
		case named && q.All != nil && *q.All:
			return out, app.InvalidIn("query", "all", "Give a book or all=true, not both")
		case !named && q.All != nil && !*q.All:
			return out, app.InvalidIn("query", "bookId", "A book is needed when all=false")
		}
		return core.CostBalances(c, q.BookID)
	})
	list(contract.OpCostsExport, func(c *app.Ctx, q contract.ExportCostsQuery) (contract.Binary, error) {
		name, content, err := core.CostsCSV(c, yearOr(c, q.Year), q.BookID, q.TagID)
		return contract.Binary{Status: http.StatusOK, Body: []byte(content), Header: http.Header{
			"Content-Type":        {"text/csv; charset=utf-8"},
			"Content-Disposition": {`attachment; filename="` + name + `"`},
		}}, err
	})

	list(contract.OpCostBooksList, core.ListCostBooks)
	create(contract.OpCostBooksCreate, core.CreateCostBook)
	get(contract.OpCostBooksGet, core.GetCostBook)
	update(contract.OpCostBooksUpdate, core.UpdateCostBook)
	update(contract.OpCostBooksParticipantsPut, core.SetCostBookParticipants)
	remove(contract.OpCostBooksDelete, core.DeleteCostBook)

	read(contract.OpCostTagsList, core.ListCostTags)
	create(contract.OpCostTagsCreate, core.CreateCostTag)
	get(contract.OpCostTagsGet, core.GetCostTag)
	update(contract.OpCostTagsUpdate, core.UpdateCostTag)
	remove(contract.OpCostTagsDelete, core.DeleteCostTag)

	read(contract.OpCostBudgetsList, core.ListCostBudgets)
	create(contract.OpCostBudgetsCreate, core.CreateCostBudget)
	list(contract.OpCostBudgetsStatus, core.CostBudgetStatus)
	get(contract.OpCostBudgetsGet, core.GetCostBudget)
	update(contract.OpCostBudgetsUpdate, core.UpdateCostBudget)
	remove(contract.OpCostBudgetsDelete, core.DeleteCostBudget)

	read(contract.OpCostForecastGet, core.GetCostForecast)
	create(contract.OpCostForecastChoose, core.SetCostForecastChoice)

	list(contract.OpCostRecurrencesList, core.ListCostRecurrences)
	create(contract.OpCostRecurrencesCreate, core.CreateCostRecurrence)
	get(contract.OpCostRecurrencesGet, core.GetCostRecurrence)
	update(contract.OpCostRecurrencesUpdate, core.UpdateCostRecurrence)
	remove(contract.OpCostRecurrencesDelete, core.DeleteCostRecurrence)
	get(contract.OpCostRecurrencesRun, core.RunCostRecurrence)

	list(contract.OpSettlementsList, core.ListSettlements)
	bind(contract.OpSettlementsCreate, func(r *Req[none, none, contract.CreateSettlementRequest]) (contract.Settlement, error) {
		payment, replayed, err := core.RecordSettlement(r.Ctx, r.Body)
		if replayed {
			r.Status(http.StatusOK)
		}
		return payment, err
	})
	get(contract.OpSettlementsGet, core.GetSettlement)
	update(contract.OpSettlementsUpdate, core.UpdateSettlement)
	remove(contract.OpSettlementsDelete, core.DeleteSettlement)
}
