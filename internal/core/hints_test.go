package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestHintsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/hints.json.gz", map[string]any{
		"createHint": CreateHint,
		"getHint":    GetHint,
		"updateHint": UpdateHint,
		"deleteHint": DeleteHint,
		"listHints": func(c *app.Ctx, q contract.ListHintsQuery, page contract.PaginationQuery) (contract.Page[contract.Hint], error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListHints(c, q)
		},
		"listAssetHints": ListAssetHints,
	})
}
