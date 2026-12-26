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

type commentSubject struct{ Title, URL string }

// commentSubjectOf is the entity commented on; a 404 when the type is unknown or the id is gone.
func commentSubjectOf(c *app.Ctx, entityType, id string) (commentSubject, error) {
	panic("not ported: comments/registry.ts")
}
