package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

// The TypeScript services answer records, the Go ones the types of the API; these show an entry and a payment the way the
// recorded answers have them.

type costTestPerson struct {
	UserID         string  `json:"userId"`
	UserName       *string `json:"userName"`
	Outside        bool    `json:"outside"`
	ShareBps       int64   `json:"shareBps"`
	AmountMinor    int64   `json:"amountMinor"`
	ConvertedMinor *int64  `json:"convertedMinor"`
}

type costTestRecord struct {
	costJoined
	CustomSplitBy *string
	Shares        []costTestPerson
	Payers        []costTestPerson
	Tags          []contract.CostTagRef
}

func costTestEntry(c *app.Ctx, id string) (*costTestRecord, error) {
	r, err := costByID(c, id)
	if err != nil {
		return nil, err
	}
	person := func(p costPerson) costTestPerson {
		return costTestPerson{p.UserID, p.Name, p.Outside, p.ShareBPS, p.AmountMinor, p.Converted}
	}
	return &costTestRecord{r.costJoined, r.customSplitBy, mapSlice(r.shares, person), mapSlice(r.payers, person), r.tags}, nil
}

func costTestEntries(c *app.Ctx, items []contract.CostEntry) ([]*costTestRecord, error) {
	out := []*costTestRecord{}
	for _, item := range items {
		r, err := costTestEntry(c, item.ID)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, nil
}

type costTestSettlement struct {
	settlementRecord
	FromID      string `json:"fromId"`
	FromOutside bool   `json:"fromOutside"`
	ToID        string `json:"toId"`
	ToOutside   bool   `json:"toOutside"`
}

func costTestPayment(c *app.Ctx, id string) (*costTestSettlement, error) {
	s, err := getSettlement(c, id)
	if err != nil {
		return nil, err
	}
	return &costTestSettlement{s, s.from().ID, s.from().Outside, s.to().ID, s.to().Outside}, nil
}

type costTestCaller struct {
	ID   string `json:"id"`
	Role string `json:"role"`
}

func (t *costTestCaller) as(c *app.Ctx) {
	c.User = nil
	if t != nil && t.ID != "" {
		c.User = &app.User{ID: t.ID, Role: t.Role}
	}
}

func costTestAs(c *app.Ctx, userID *string) {
	(&costTestCaller{ID: or(userID, "")}).as(c)
}

func TestCostEntriesAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_entries.json.gz", map[string]any{
		"countReviewNeeded": CountReviewNeeded,
		"createCost": func(c *app.Ctx, in contract.CreateCostRequest, createdBy *string, origin *struct {
			Source       string  `json:"source"`
			ConnectionID string  `json:"connectionId"`
			Ref          string  `json:"ref"`
			URL          *string `json:"url"`
		}, of *struct {
			ID   string `json:"id"`
			Date string `json:"date"`
		}) (*costTestRecord, error) {
			entry := NewCost{CreateCostRequest: in, CreatedBy: createdBy}
			if origin != nil {
				entry.Origin = &CostOrigin{origin.Source, TiedOrigin{ConnectionID: origin.ConnectionID, Ref: origin.Ref, URL: origin.URL}}
			}
			if of != nil {
				entry.RecurrenceID, entry.RecurrenceDate = &of.ID, &of.Date
			}
			id, err := insertCost(c, entry)
			if err != nil {
				return nil, err
			}
			return costTestEntry(c, id)
		},
		"deleteCost":    DeleteCost,
		"flagForReview": flagCostsForReview,
		"getCost":       costTestEntry,
		"listCosts": func(c *app.Ctx, q contract.ListCostsQuery, page contract.PaginationQuery, viewer *string) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			costTestAs(c, viewer)
			found, err := ListCosts(c, q)
			if err != nil {
				return nil, err
			}
			items, err := costTestEntries(c, found.Items)
			return contract.Page[*costTestRecord]{Items: items, NextCursor: found.NextCursor}, err
		},
		"recordCost": func(c *app.Ctx, in contract.CreateCostRequest, createdBy *string) (any, error) {
			costTestAs(c, createdBy)
			out, replayed, err := RecordCost(c, in)
			if err != nil {
				return nil, err
			}
			entry, err := costTestEntry(c, out.ID)
			return map[string]any{"cost": entry, "replayed": replayed}, err
		},
		"reviewCost": func(c *app.Ctx, id string, userID *string) (*costTestRecord, error) {
			costTestAs(c, userID)
			if _, err := ReviewCost(c, id); err != nil {
				return nil, err
			}
			return costTestEntry(c, id)
		},
		"updateCost": func(c *app.Ctx, id string, patch contract.UpdateCostRequest, by struct {
			FuelLogID *string `json:"fuelLogId"`
			UserID    *string `json:"userId"`
		}) (*costTestRecord, error) {
			costTestAs(c, by.UserID)
			if _, err := UpdateCost(c, id, patch, by.FuelLogID); err != nil {
				return nil, err
			}
			return costTestEntry(c, id)
		},
		"yearRange": func(_ *app.Ctx, year int64) map[string]string {
			from, to := costYear(year)
			return map[string]string{"from": from, "to": to}
		},
	})
}

func TestCostBooksAgainstTypeScript(t *testing.T) {
	required := func(f func(*app.Ctx, string, string) (row.CostBook, error)) func(*app.Ctx, string, *string) (row.CostBook, error) {
		return func(c *app.Ctx, id string, field *string) (row.CostBook, error) { return f(c, id, or(field, "bookId")) }
	}
	golden.ReplayDB(t, "testdata/costs_books.json.gz", map[string]any{
		"createCostBook":  CreateCostBook,
		"defaultCostBook": defaultCostBook,
		"deleteCostBook":  DeleteCostBook,
		"findCostBookRow": FindCostBook,
		"getCostBook":     GetCostBook,
		"getCostBookRow":  getCostBookRow,
		"listCostBooks": func(c *app.Ctx, q contract.ListCostBooksQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListCostBooks(c, q)
		},
		"requireCostBook":         required(requireCostBook),
		"requireOpenCostBook":     required(requireOpenCostBook),
		"setCostBookParticipants": SetCostBookParticipants,
		"updateCostBook":          UpdateCostBook,
	})
}

func TestCostTagsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_tags.json.gz", map[string]any{
		"createCostTag": CreateCostTag,
		"deleteCostTag": DeleteCostTag,
		"getCostTag":    GetCostTag,
		"getCostTagRow": getCostTagRow,
		"listCostTags": func(c *app.Ctx) (any, error) {
			found, err := ListCostTags(c)
			return found.Items, err
		},
		"requireTagIds": requireTagIDs,
		"tagsOfEntries": tagsOfEntries,
		"updateCostTag": UpdateCostTag,
	})
}

func TestCostBudgetsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_budgets.json.gz", map[string]any{
		"costBudgetStatus":      CostBudgetStatus,
		"createCostBudget":      CreateCostBudget,
		"dashboardBudgetAlerts": DashboardBudgetAlerts,
		"deleteCostBudget":      DeleteCostBudget,
		"getCostBudget":         GetCostBudget,
		"listCostBudgets": func(c *app.Ctx) (any, error) {
			found, err := ListCostBudgets(c)
			return found.Items, err
		},
		"notifyBudgets":    notifyBudgets,
		"updateCostBudget": UpdateCostBudget,
	})
}

func TestCostRecurrencesAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_recurrences.json.gz", map[string]any{
		"bookDueRecurrences": func(c *app.Ctx, only struct {
			ID string `json:"id"`
		}) (any, error) {
			booked, failed, err := bookDueCostRecurrences(c, only.ID)
			return map[string]int64{"booked": booked, "failed": failed}, err
		},
		"createCostRecurrence": func(c *app.Ctx, in contract.CreateCostRecurrenceRequest, createdBy *string) (any, error) {
			costTestAs(c, createdBy)
			id, err := createCostRecurrence(c, in)
			if err != nil {
				return nil, err
			}
			return costRecurrence(c, id)
		},
		"deleteCostRecurrence": DeleteCostRecurrence,
		"getCostRecurrence":    costRecurrence,
		"listCostRecurrences": func(c *app.Ctx, q contract.ListCostRecurrencesQuery) (any, error) {
			found, err := ListCostRecurrences(c, q)
			return found.Items, err
		},
		"runCostRecurrenceNow": RunCostRecurrence,
		"updateCostRecurrence": func(c *app.Ctx, id string, patch contract.UpdateCostRecurrenceRequest) (any, error) {
			if err := c.Tx(func() error { return updateCostRecurrence(c, id, patch) }); err != nil {
				return nil, err
			}
			return costRecurrence(c, id)
		},
	})
}

func TestCostSettlementsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_settlements.json.gz", map[string]any{
		"canEditSettlement": func(_ *app.Ctx, s struct {
			ToID      string `json:"toId"`
			ToOutside bool   `json:"toOutside"`
		}, caller costTestCaller) bool {
			return mayRecord(&app.User{ID: caller.ID, Role: caller.Role}, personRef{s.ToID, s.ToOutside})
		},
		"createSettlement": func(c *app.Ctx, in contract.CreateSettlementRequest, createdBy *string) (*costTestSettlement, error) {
			id, err := createSettlement(c, in, createdBy)
			if err != nil {
				return nil, err
			}
			return costTestPayment(c, id)
		},
		"deleteSettlement": func(c *app.Ctx, id string, caller *costTestCaller) error {
			caller.as(c)
			return DeleteSettlement(c, id)
		},
		"getSettlement": costTestPayment,
		"listSettlements": func(c *app.Ctx, q contract.ListSettlementsQuery, page contract.PaginationQuery, viewer *string) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			costTestAs(c, viewer)
			found, err := ListSettlements(c, q)
			if err != nil {
				return nil, err
			}
			items := []*costTestSettlement{}
			for _, item := range found.Items {
				payment, err := costTestPayment(c, item.ID)
				if err != nil {
					return nil, err
				}
				items = append(items, payment)
			}
			return contract.Page[*costTestSettlement]{Items: items, NextCursor: found.NextCursor}, nil
		},
		"mayRecordRequest": func(_ *app.Ctx, caller costTestCaller, in contract.CreateSettlementRequest) bool {
			return mayRecord(&app.User{ID: caller.ID, Role: caller.Role}, refOf(in.ToUserID, in.ToParticipantID))
		},
		"recordSettlement": func(c *app.Ctx, in contract.CreateSettlementRequest, caller *costTestCaller) (any, error) {
			caller.as(c)
			out, replayed, err := RecordSettlement(c, in)
			if err != nil {
				return nil, err
			}
			payment, err := costTestPayment(c, out.ID)
			return map[string]any{"settlement": payment, "replayed": replayed}, err
		},
		"updateSettlement": func(c *app.Ctx, id string, patch contract.UpdateSettlementRequest, caller *costTestCaller) (*costTestSettlement, error) {
			caller.as(c)
			if _, err := UpdateSettlement(c, id, patch); err != nil {
				return nil, err
			}
			return costTestPayment(c, id)
		},
	})
}

func TestCostViewsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_views.json.gz", map[string]any{
		"costBalances": func(c *app.Ctx, of struct {
			BookID *string `json:"bookId"`
		}, viewer *costTestCaller) (contract.CostBalances, error) {
			viewer.as(c)
			return costBalances(c, of.BookID, c.User)
		},
		"costsSummary": func(c *app.Ctx, year int64, of contract.CostsSummaryQuery) (contract.CostsSummary, error) {
			return CostsSummary(c, year, of.AssetID, of.BookID, of.TagID)
		},
		"costsYearToDate": CostsYearToDate,
		"dashboardBalances": func(c *app.Ctx, userID string, role *string) (contract.DashboardBalances, error) {
			(&costTestCaller{userID, or(role, "")}).as(c)
			return DashboardBalances(c)
		},
		"settle": func(_ *app.Ctx, balances []money.Balance) []money.Transfer { return money.Settle(balances) },
	})
}

func TestCostMovesAgainstTypeScript(t *testing.T) {
	// The refusal's text and details are compared where moveCostsToBook throws it.
	golden.ReplayDB(t, "testdata/costs_move.json.gz", map[string]any{"moveCostsToBook": MoveCostsToBook}, "bookSplitRefusal")
}

func TestCostReadsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_reads.json.gz", map[string]any{
		"costsCsv": func(c *app.Ctx, year int64, of contract.ExportCostsQuery) (string, error) {
			_, content, err := CostsCSV(c, year, of.BookID, of.TagID)
			return content, err
		},
		"csvAmount": func(_ *app.Ctx, amount int64, currency string) (string, error) { return csvAmount(amount, currency) },
		"csvField":  func(_ *app.Ctx, value *string) string { return csvField(or(value, "")) },
		"groupBookCostsOf": func(c *app.Ctx, by string, ids []string) (map[string]int64, error) {
			column := "defect_id"
			if by == "serviceLogId" {
				column = "service_log_id"
			}
			return groupBookCostsOf(c, column, ids)
		},
		"latestExchangeRates": ExchangeRates,
		"ledgerEntryOf": func(_ *app.Ctx, e struct {
			AmountMinor     int64   `json:"amountMinor"`
			Currency        string  `json:"currency"`
			BaseAmountMinor *int64  `json:"baseAmountMinor"`
			BaseCurrency    *string `json:"baseCurrency"`
			SplitMode       string  `json:"splitMode"`
			PaidByUserID    *string `json:"paidByUserId"`
		}, household string) *money.Entry {
			amount := money.HouseholdAmount(e.AmountMinor, e.Currency, e.BaseAmountMinor, e.BaseCurrency, household)
			if amount == nil {
				return nil
			}
			entry := money.Entry{AmountMinor: e.AmountMinor, SplitMode: e.SplitMode, PaidByUserID: e.PaidByUserID}
			if e.Currency != household {
				entry.HouseholdMinor = amount
			}
			return &entry
		},
		"paymentIn": func(_ *app.Ctx, p struct {
			AmountMinor     int64   `json:"amountMinor"`
			Currency        string  `json:"currency"`
			BaseAmountMinor *int64  `json:"baseAmountMinor"`
			BaseCurrency    *string `json:"baseCurrency"`
		}, household string) *int64 {
			return money.HouseholdAmount(p.AmountMinor, p.Currency, p.BaseAmountMinor, p.BaseCurrency, household)
		},
		"recentCategories": func(c *app.Ctx, of contract.RecentCategoriesQuery, options struct {
			Entries *int64 `json:"entries"`
		}) (contract.RecentCategories, error) {
			return recentCategories(c, of.BookID, or(options.Entries, contract.RecentCategoryEntries))
		},
	})
}

func TestCostNamesAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/costs_names.json.gz", map[string]any{"nameKey": js.NameKey})
}
