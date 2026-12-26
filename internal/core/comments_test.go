package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

type recordedViewer struct {
	ID   string `json:"id"`
	Role string `json:"role"`
}

func (v recordedViewer) on(c *app.Ctx) *app.Ctx {
	c.User = &app.User{ID: v.ID, Role: v.Role}
	return c
}

// Five recorded calls are left out: the tests change the row or break the renderer while TypeScript renders.
func TestCommentsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/comments.json.gz", map[string]any{
		"allCommentsOf": func(c *app.Ctx, v recordedViewer, entityType, id string) ([]contract.Comment, error) {
			return allCommentsOf(v.on(c), Viewer{ID: v.ID, Admin: v.Role == "admin"}, entityType, id)
		},
		"createComment": func(c *app.Ctx, v recordedViewer, body contract.CreateCommentRequest) (contract.Comment, error) {
			return CreateComment(t.Context(), v.on(c), body)
		},
		"listComments": func(c *app.Ctx, v recordedViewer, q contract.ListCommentsQuery, page contract.PaginationQuery) (contract.Page[contract.Comment], error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListComments(v.on(c), q)
		},
		"updateComment": func(c *app.Ctx, v recordedViewer, id, body string) (contract.Comment, error) {
			return UpdateComment(v.on(c), id, contract.UpdateCommentRequest{BodyMd: body})
		},
		"deleteComment": func(c *app.Ctx, v recordedViewer, id string) error { return DeleteComment(v.on(c), id) },
	}, "countCommentsOf") // only tests ask; the API reads commentCount
}
