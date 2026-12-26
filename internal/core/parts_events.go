package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

func init() {
	OnCompletionRecorded.On(consumeParts)
	OnCompletionRevoked.On(restoreParts)
}

// consumeParts: completing a task takes the linked parts out of stock, never below zero. Skipping a task uses nothing.
func consumeParts(c *app.Ctx, done CompletionFacts) error {
	if done.Kind != "done" {
		return nil
	}
	links, err := db.List[row.TaskPart](c.DB, "WHERE task_id = ?", done.TaskID)
	if err != nil {
		return err
	}
	for _, l := range links {
		m := movement{delta: -l.Qty, reason: "used", userID: done.UserID, completionID: &done.ID}
		if err := applyMovement(c, l.PartID, m, true); err != nil {
			return err
		}
	}
	return nil
}

// restoreParts puts back exactly what an undone completion took out, as a correction.
func restoreParts(c *app.Ctx, undone CompletionRevoked) error {
	type taken struct {
		PartID string
		Delta  int64
	}
	net, err := db.Query[taken](c.DB, "SELECT part_id, sum(delta) FROM part_movements WHERE completion_id = ? GROUP BY part_id",
		undone.Completion.ID)
	if err != nil {
		return err
	}
	for _, t := range net {
		if t.Delta == 0 {
			continue
		}
		m := movement{delta: -t.Delta, reason: "correction", userID: &undone.RevokedBy, completionID: &undone.Completion.ID}
		if err := applyMovement(c, t.PartID, m, false); err != nil {
			return err
		}
	}
	return nil
}
