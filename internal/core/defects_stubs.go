package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// defectPDF is the list of the defects that fit the query as a PDF in the language given.
func defectPDF(c *app.Ctx, q contract.ExportDefectsQuery, locale string) ([]byte, error) {
	panic("not ported: defects/pdf.ts")
}
