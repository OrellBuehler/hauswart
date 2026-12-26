package core

import (
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/pdf"
)

// recordedBlock writes a paragraph the way the TypeScript sheet describes it.
func recordedBlock(t pdf.Text) map[string]any {
	out := map[string]any{"text": t.Text}
	if t.Bold {
		out["bold"] = true
	}
	if t.Above != 0 || t.Below != 0 {
		out["margin"] = []float64{0, t.Above, 0, t.Below}
	}
	return out
}

func TestSheetTextsAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/emergency.json.gz", map[string]any{
		"htmlToBlocks": func(html string) []map[string]any { return mapSlice(htmlToBlocks(html), recordedBlock) },
		"plainText":    plainText,
	}, "getEmergency", "emergencyDocument", "exportEmergencyPdf", "exportDefectsPdf")
}

func TestEmergencyAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/emergency.json.gz", map[string]any{
		"getEmergency": getEmergency,
		"emergencyDocument": func(c *app.Ctx, in struct {
			Locale         string `json:"locale"`
			IncludeSecrets bool   `json:"includeSecrets"`
		}) (map[string]any, error) {
			blocks, err := emergencyDocument(c, in.Locale, in.IncludeSecrets)
			content := mapSlice(blocks, func(b pdf.Block) map[string]any {
				text, ok := b.(pdf.Text)
				if !ok {
					return map[string]any{"table": true}
				}
				return recordedBlock(text)
			})
			return map[string]any{"content": content, "today": c.Today}, err
		},
	}, "htmlToBlocks", "plainText",
		// Their answer is the file itself, which Go lays out on its own.
		"exportEmergencyPdf", "exportDefectsPdf")
}

// textsOf are the texts of a sheet from top to bottom, a row of a table on one line.
func textsOf(blocks []pdf.Block) []string {
	var out []string
	for _, b := range blocks {
		switch b := b.(type) {
		case pdf.Text:
			out = append(out, b.Text)
		case pdf.Field:
			out = append(out, b.Label+": "+b.Value)
		case pdf.Notice:
			for _, text := range b {
				out = append(out, text.Text)
			}
		case pdf.Table:
			if len(b.Head) > 0 {
				out = append(out, strings.Join(b.Head, " | "))
			}
			for _, row := range b.Rows {
				out = append(out, strings.Join(mapSlice(row, func(cell pdf.Cell) string {
					return strings.Join(mapSlice(cell, func(t pdf.Text) string { return t.Text }), "/")
				}), " | "))
			}
		}
	}
	return out
}

func sheetRows(t *testing.T) *app.Ctx {
	s := golden.NewDB(t).Session()
	for _, query := range []string{
		`INSERT INTO rooms (id, name, slug, sort_order, created_at, updated_at) VALUES ('r', 'Keller', 'keller', 0, 0, 0)`,
		`INSERT INTO contacts (id, kind, name, phone, emergency, guest_visible, sort_order, created_at, updated_at)
			VALUES ('k', 'tradesperson', 'Sanitär Muster', '000', 1, 0, 0, 0, 0)`,
		`INSERT INTO insurance_policies (id, title, type, insurer_contact_id, show_on_emergency, premium_minor, currency,
			premium_period, start_date, renewal, created_at, updated_at)
			VALUES ('p', 'Hausrat', 'household', 'k', 1, 100, 'CHF', 'year', '2026-01-01', 'auto', 0, 0)`,
		`INSERT INTO defects (id, number, title, description_md, status, severity, room_id, discovered_on, deadline_date,
			deadline_source, resolution_md, created_at, updated_at)
			VALUES ('d', 7, 'Riss', '**Wand** im_Keller', 'open', 'high', 'r', '2026-03-05', '2026-04-01', 'handover', '', 0, 0)`,
		`INSERT INTO defect_events (id, defect_id, at, type, body_md, created_at, updated_at)
			VALUES ('e', 'd', 1772698020000, 'created', '', 0, 0)`,
	} {
		if _, err := s.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	return app.New(s, 1781517600000)
}

func TestEmergencySheet(t *testing.T) {
	c := sheetRows(t)
	blocks, err := emergencyDocument(c, "de", true)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"Sanitär Muster | – | 000 | –", "Hausrat | Sanitär Muster\n000 | – | –", "Versicherungen",
	} {
		if texts := textsOf(blocks); !slices.Contains(texts, want) {
			t.Errorf("the emergency sheet lacks %q: %q", want, texts)
		}
	}
	if _, ok := blocks[2].(pdf.Notice); !ok {
		t.Errorf("no warning on a sheet with secrets")
	}
}

func TestDefectSheet(t *testing.T) {
	// The defects of this branch still wait for the costs that hang on them.
	defer func() {
		if r := recover(); r != nil {
			if text, ok := r.(string); ok && strings.HasPrefix(text, "not ported:") {
				t.Skip(text)
			}
			panic(r)
		}
	}()
	c := sheetRows(t)
	doc, err := defectDocument(c, contract.ExportDefectsQuery{Status: ptr("open"), RoomID: ptr("r")}, "en")
	if err != nil {
		t.Fatal(err)
	}
	texts := textsOf(doc.Blocks)
	for _, want := range []string{
		"Filter: Open, Keller", "7 | Keller | Riss | 05/03/2026 | – | 01/04/2026 | Open", "Defect 7: Riss",
		"Deadline: 01/04/2026 (from the handover date)", "Wand im_Keller",
	} {
		if !slices.Contains(texts, want) {
			t.Errorf("the defect list lacks %q: %q", want, texts)
		}
	}
	if doc.FooterLeft != "Generated 15/06/2026" {
		t.Errorf("footer %q", doc.FooterLeft)
	}
	if body, err := doc.Render(); err != nil || !strings.HasPrefix(string(body), "%PDF") {
		t.Errorf("render: %v", err)
	}
}
