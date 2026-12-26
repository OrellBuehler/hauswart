package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
)

func GetDefect(c *app.Ctx, id string) (contract.Defect, error) {
	panic("not ported: defects/defects.ts")
}

// insertDefect answers the id.
func insertDefect(c *app.Ctx, in contract.CreateDefectRequest, createdBy *string) (string, error) {
	panic("not ported: defects/defects.ts")
}

func recomputeHandoverDeadlines(c *app.Ctx) error { panic("not ported: defects/defects.ts") }

// selectAllDefects is every defect that fits the filter, sorted; the cursor and limit of the filter are not looked at.
func selectAllDefects(c *app.Ctx, q contract.ListDefectsQuery) ([]contract.Defect, error) {
	panic("not ported: defects/defects.ts")
}
