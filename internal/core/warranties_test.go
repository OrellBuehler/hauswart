package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestWarrantiesAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/warranties.json.gz", map[string]any{
		"warrantyStatus": func(_ *app.Ctx, until, today string) map[string]any {
			status, daysLeft := warrantyStatus(until, today)
			return map[string]any{"status": status, "daysLeft": daysLeft}
		},
		"allWarranties": allWarranties,
		"listWarranties": func(c *app.Ctx, q contract.ListWarrantiesQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListWarranties(c, q)
		},
		"dashboardWarranties": dashboardWarranties,
	})
}
