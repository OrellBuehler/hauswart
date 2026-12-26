package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// Viewer is who reads or writes comments.
type Viewer struct {
	ID    string
	Admin bool
}

func allCommentsOf(c *app.Ctx, viewer Viewer, entityType, entityID string) ([]contract.Comment, error) {
	panic("not ported: comments/comments.ts")
}
