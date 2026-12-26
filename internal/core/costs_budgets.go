package core

import (
	"cmp"
	"context"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	costBudgetTaken = "There is a budget for this book, category and period already"
	costBudgetScope = "Give a book, a category or both."
)

type costBudgetRecord struct {
	row.CostBudget
	BookName *string
}

// costBudgets are the budgets in the order they were made.
func costBudgets(c *app.Ctx, where string, args ...any) ([]contract.CostBudget, error) {
	rows, err := db.Query[costBudgetRecord](c.DB, "SELECT "+row.CostBudgetTable.Cols("g")+
		", b.name FROM cost_budgets g LEFT JOIN cost_books b ON b.id = g.book_id "+where+" ORDER BY g.rowid", args...)
	return mapSlice(rows, func(r costBudgetRecord) contract.CostBudget { return wire[contract.CostBudget](r) }), err
}

func ListCostBudgets(c *app.Ctx) (contract.ListCostBudgetsResponse, error) {
	items, err := costBudgets(c, "")
	return contract.ListCostBudgetsResponse{Items: items}, err
}

func GetCostBudget(c *app.Ctx, id string) (contract.CostBudget, error) {
	items, err := costBudgets(c, "WHERE g.id = ?", id)
	if err != nil || len(items) == 0 {
		return contract.CostBudget{}, orNotFound(err, "Cost budget")
	}
	return items[0], nil
}

// CreateCostBudget: the amount is in the household currency of the day it is set; changing the household currency later
// does not convert it.
func CreateCostBudget(c *app.Ctx, in contract.CreateCostBudgetRequest) (out contract.CostBudget, err error) {
	book, category := filled(in.BookID.V), filled(in.Category.V)
	if book == nil && category == nil {
		return out, app.InvalidField("bookId", costBudgetScope)
	}
	err = c.Tx(func() error {
		if book != nil {
			if _, err := requireCostBook(c, *book, "bookId"); err != nil {
				return err
			}
		}
		household, err := GetHousehold(c)
		if err != nil {
			return err
		}
		created, err := db.Insert[row.CostBudget](c.DB, db.Set{"book_id": in.BookID.V, "category": in.Category.V, "period": in.Period,
			"amount_minor": in.AmountMinor, "currency": household.Currency, "active": or(in.Active, true)})
		if db.IsUnique(err) {
			return app.Conflict(costBudgetTaken)
		}
		if err != nil {
			return err
		}
		out, err = GetCostBudget(c, created.ID)
		return err
	})
	return out, err
}

func UpdateCostBudget(c *app.Ctx, id string, patch contract.UpdateCostBudgetRequest) (out contract.CostBudget, err error) {
	err = c.Tx(func() error {
		current, err := GetCostBudget(c, id)
		if err != nil {
			return err
		}
		if filled(patch.BookID.Or(current.BookID)) == nil && filled(patch.Category.Or(current.Category)) == nil {
			return app.InvalidField("bookId", costBudgetScope)
		}
		if book := filled(patch.BookID.V); book != nil {
			if _, err := requireCostBook(c, *book, "bookId"); err != nil {
				return err
			}
		}
		_, err = db.Update[row.CostBudget](c.DB, db.From(patch), "WHERE id = ?", id)
		if db.IsUnique(err) {
			return app.Conflict(costBudgetTaken)
		}
		if err != nil {
			return err
		}
		out, err = GetCostBudget(c, id)
		return err
	})
	return out, err
}

func DeleteCostBudget(c *app.Ctx, id string) error {
	return deleteByID[row.CostBudget](c, id, "Cost budget")
}

// CostBudgetStatus is where every active budget stands in the month or year asked about, today's by default: what the
// expense entries of its book and category in its currency add up to, refunds netted off.
func CostBudgetStatus(c *app.Ctx, q contract.CostBudgetStatusQuery) (out contract.CostBudgetStatus, err error) {
	todayYear, _ := strconv.ParseInt(c.Today[:4], 10, 64)
	todayMonth, _ := strconv.ParseInt(c.Today[5:7], 10, 64)
	out = contract.CostBudgetStatus{Year: or(q.Year, todayYear), Month: or(q.Month, todayMonth),
		WarningPercent: contract.BudgetWarningPercent, Items: []contract.CostBudgetStatusItem{}}
	budgets, err := costBudgets(c, "WHERE g.active = 1")
	if err != nil {
		return out, err
	}
	for _, budget := range budgets {
		from, to := money.BudgetRange(budget.Period, int(out.Year), int(out.Month))
		var scope db.Filter
		scope.Add("e.counts_as_expense = 1 AND e.date >= ? AND e.date <= ?", from, to)
		if budget.BookID != nil {
			scope.Add("e.book_id = ?", *budget.BookID)
		}
		if budget.Category != nil {
			scope.Add("e.category = ?", *budget.Category)
		}
		// Entries of ordinary books count by their amount in the budget's currency; in a group book (people outside the
		// household) only what the household's members bear counts.
		conditions := scope.Where()[len("WHERE "):]
		currency := budget.Currency
		total, err := db.QueryOne[struct{ Spent, Count int64 }](c.DB, "SELECT coalesce(sum("+amountIn("e")+"), 0), count(*) FROM cost_entries e "+
			scope.Where()+" AND "+countsIn("e")+" AND "+notInGroupBook("e.book_id"),
			append(append([]any{currency}, scope.Args...), currency, currency)...)
		if err != nil {
			return out, err
		}
		group, err := groupBookSpend(c, currency, conditions, scope.Args...)
		if err != nil {
			return out, err
		}
		item := contract.CostBudgetStatusItem{Budget: budget, PeriodFrom: from, PeriodTo: to,
			SpentMinor: total.Spent, EntryCount: total.Count + int64(len(group))}
		for _, entry := range group {
			item.SpentMinor += entry.SpendMinor
		}
		item.RemainingMinor, item.PercentUsed, item.State = money.BudgetUsage(item.SpentMinor, budget.AmountMinor, contract.BudgetWarningPercent)
		out.Items = append(out.Items, item)
	}
	household, err := GetHousehold(c)
	out.Currency = household.Currency
	return out, err
}

// DashboardBudgetAlerts is how many budgets of today are over their amount or close to it, and the most urgent ones:
// exceeded before warning, the higher share used first, then the order they were made in.
func DashboardBudgetAlerts(c *app.Ctx) (out contract.DashboardBudgetAlerts, err error) {
	status, err := CostBudgetStatus(c, contract.CostBudgetStatusQuery{})
	if err != nil {
		return out, err
	}
	alerting := slices.DeleteFunc(status.Items, func(i contract.CostBudgetStatusItem) bool { return i.State == contract.CostBudgetStateOk })
	slices.SortStableFunc(alerting, func(a, b contract.CostBudgetStatusItem) int {
		if a.State != b.State {
			if a.State == contract.CostBudgetStateExceeded {
				return -1
			}
			return 1
		}
		return cmp.Compare(b.PercentUsed, a.PercentUsed)
	})
	out.Top = []contract.DashboardBudgetAlert{}
	for i, item := range alerting {
		if item.State == contract.CostBudgetStateExceeded {
			out.Exceeded++
		} else {
			out.Warning++
		}
		if i < contract.DashboardBudgetAlertsTop {
			b := item.Budget
			out.Top = append(out.Top, contract.DashboardBudgetAlert{BudgetID: b.ID, BookID: b.BookID, BookName: b.BookName,
				Category: b.Category, Period: b.Period, AmountMinor: b.AmountMinor, SpentMinor: item.SpentMinor, Currency: b.Currency,
				PercentUsed: item.PercentUsed, State: item.State})
		}
	}
	return out, nil
}

// budgetName is what a budget covers: the category, the book, or "category (book)".
func budgetName(b contract.CostBudget, locale string) string {
	if b.Category == nil {
		return or(b.BookName, "")
	}
	name := i18n.T(locale, "cost_category_"+*b.Category)
	if book := or(b.BookName, ""); book != "" {
		name += " (" + book + ")"
	}
	return name
}

// notifyBudgets tells everybody about each active budget that has reached the warning share or all of its amount in the
// month or year of today: once per budget, period and threshold, and never the warning after the other one was announced
// (a refund or a raised amount brought it down). Run by the evaluation cycle, not by the writes that spend the money.
func notifyBudgets(c *app.Ctx) (made int64, err error) {
	status, err := CostBudgetStatus(c, contract.CostBudgetStatusQuery{})
	if err != nil {
		return 0, err
	}
	reached := slices.DeleteFunc(status.Items, func(i contract.CostBudgetStatusItem) bool { return i.State == contract.CostBudgetStateOk })
	if len(reached) == 0 {
		return 0, nil
	}
	people, err := db.List[row.User](c.DB, "")
	if err != nil {
		return 0, err
	}
	for _, item := range reached {
		prefix := "budget:" + item.Budget.ID + ":" + item.PeriodFrom + ":"
		threshold, title := "100:", contract.NotificationTitleKeyNotificationBudgetExceeded
		if item.State != contract.CostBudgetStateExceeded {
			threshold, title = "80:", contract.NotificationTitleKeyNotificationBudgetWarning
			// A prefix holds a budget id and a date, so nothing in it is a wildcard.
			n, err := db.Count[row.Notification](c.DB, "WHERE dedupe_key LIKE ?", prefix+"100:%")
			if err != nil {
				return made, err
			}
			if n > 0 {
				continue
			}
		}
		for _, person := range people {
			isNew, err := notifyPerson(context.Background(), c, NewNotification{
				UserID: &person.ID, Kind: "budget", DedupeKey: prefix + threshold + person.ID, TitleKey: title,
				Params: map[string]any{"name": budgetName(item.Budget, person.Locale), "percent": item.PercentUsed},
				URL:    ptr("/costs/budgets"),
			}, Recipient{ID: person.ID, Locale: person.Locale})
			if err != nil {
				return made, err
			}
			if isNew {
				made++
			}
		}
	}
	return made, nil
}
