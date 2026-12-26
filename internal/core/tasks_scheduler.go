package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// runEvaluationCycle refreshes every task's state, then announces what changed and the budgets that reached a threshold.
func runEvaluationCycle(ctx context.Context, c *app.Ctx) (evaluated, failed, notifications int64, err error) {
	if evaluated, failed, err = evaluateActive(c); err != nil {
		return evaluated, failed, 0, err
	}
	if notifications, err = generateNotifications(ctx, c); err != nil {
		return evaluated, failed, notifications, err
	}
	// The budget pass must not take the rest of the cycle with it.
	budgets, err := notifyBudgets(c)
	if err != nil {
		logs.Error("costs.budget_notifications_failed", err)
		return evaluated, failed, notifications, nil
	}
	return evaluated, failed, notifications + budgets, nil
}

// SweepTasks is one evaluation cycle: completions and edits evaluate on their own, this covers the passing of time.
func SweepTasks(c *app.Ctx) error {
	_, _, _, err := runEvaluationCycle(context.Background(), c)
	return err
}
