package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// Five recorded searches are left out: their hits tie in rank or come from an updated asset, and a replay builds the
// index anew, in another order and without what only the update writes into it.
func TestSearchAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/search.json.gz", map[string]any{
		"ftsExpression": func(_ *app.Ctx, text string) *string { return filled(new(ftsExpression(text))) },
		"search": func(c *app.Ctx, q contract.SearchQuery) ([]contract.SearchHit, error) {
			return searchIndex(c, q.Q, or(q.Type, ""), q.Limit)
		},
		"searchRefs": func(c *app.Ctx, kind, text string, limit *int64) ([]string, error) {
			return searchRefs(c, kind, text, or(limit, 500))
		},
	})
}
