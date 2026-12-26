package core

import "github.com/orellbuehler/hauswart/internal/app"

// assertTaskOpenForBooking refuses a receipt task that no longer takes a cost entry.
func assertTaskOpenForBooking(c *app.Ctx, taskID string) error {
	panic("not ported: ai-tasks/booking.ts")
}

// takeLease claims the receipt task for the user who books for it.
func takeLease(c *app.Ctx, taskID string, userID *string) error {
	panic("not ported: ai-tasks/booking.ts")
}

func countAITasks(c *app.Ctx, status string) (int64, error) {
	panic("not ported: ai-tasks/ai-tasks.ts countAiTasks")
}
