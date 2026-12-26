package money

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// BudgetRange is the calendar month or year a budget is measured for, both days included.
func BudgetRange(period string, year, month int) (from, to string) {
	if period == contract.CostBudgetPeriodYear {
		return dates.Format(year, 1, 1), dates.Format(year, 12, 31)
	}
	return dates.Format(year, month, 1), dates.Format(year, month, dates.DaysInMonth(year, month))
}

// BudgetUsage is what is left of a budget and how far it is used: the percentage rounded down, `warning` from
// warningPercent of the amount and `exceeded` once all of it is spent, worked out on the amounts.
func BudgetUsage(spent, amount, warningPercent int64) (remaining, percent int64, state string) {
	used := max(0, spent)
	switch {
	case used >= amount:
		state = contract.CostBudgetStateExceeded
	case used*100 >= amount*warningPercent:
		state = contract.CostBudgetStateWarning
	default:
		state = contract.CostBudgetStateOk
	}
	return amount - spent, used * 100 / amount, state
}
