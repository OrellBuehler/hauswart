package pdf

import (
	"bytes"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func pages(t *testing.T, file []byte) int {
	t.Helper()
	m := regexp.MustCompile(`(?s)/Type\s*/Pages.*?/Count\s+(\d+)`).FindSubmatch(file)
	if !bytes.HasPrefix(file, []byte("%PDF-")) || !bytes.HasSuffix(bytes.TrimSpace(file), []byte("%%EOF")) || m == nil {
		t.Fatalf("not a PDF: %.60q", file)
	}
	n, _ := strconv.Atoi(string(m[1]))
	return n
}

func sheet(blocks ...Block) Doc {
	return Doc{Title: "Mängelliste", Date: "2026-06-15", FooterLeft: "Erstellt am 15.06.2026", Blocks: blocks,
		FooterPage: func(page, pages int) string { return "Seite " + strconv.Itoa(page) + " von " + strconv.Itoa(pages) }}
}

func render(t *testing.T, d Doc) []byte {
	t.Helper()
	file, err := d.Render()
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func example(rows int) Doc {
	table := Table{Widths: []float64{26, 80, 0, 50}, Head: []string{"Nr.", "Ort", "Beschreibung", "Status"}}
	for i := range rows {
		table.Rows = append(table.Rows, []Cell{{{Text: strconv.Itoa(i + 1)}}, {{Text: "Bad"}, {Text: "Lavabo", Color: Muted}},
			{{Text: "Riss über der Tür – Größe ß 😀 " + strings.Repeat("lang ", i%7*4), Bold: true}}, {{Text: "offen"}}})
	}
	return sheet(
		Text{Text: "Mängelliste", Size: 18, Bold: true},
		Text{Text: "Haushalt Muster", Color: Muted, Above: 2},
		Notice{{Text: "Vertraulich", Bold: true, Size: 14, Color: Red}, {Text: "Dieses Blatt enthält Zugangsdaten. " + strings.Repeat("Nicht liegen lassen. ", 12), Color: Red, Above: 2}},
		Text{Text: "Überblick", Size: 13, Bold: true, Above: 16, Below: 6, KeepWithNext: true},
		table,
		Text{Text: "Mangel 1", Size: 12, Bold: true, Above: 18, Below: 4, KeepWithNext: true},
		Field{"Ort", "Bad / Lavabo"}, Field{"Link", "https://example.org/" + strings.Repeat("x", 200)},
		Text{Text: "• eingerückt\nzweite Zeile", Inset: 8},
	)
}

func TestRender(t *testing.T) {
	small := render(t, example(3))
	if n := pages(t, small); n != 1 {
		t.Errorf("%d pages for three rows", n)
	}
	if !bytes.Contains(small, []byte("/MediaBox [0 0 595.28")) {
		t.Error("not A4")
	}
	if !bytes.Equal(small, render(t, example(3))) {
		t.Error("the same input gave other bytes")
	}
	if n := pages(t, render(t, example(120))); n < 4 {
		t.Errorf("%d pages for 120 rows", n)
	}
	if path := os.Getenv("PDF_EXAMPLE"); path != "" {
		if err := os.WriteFile(path, render(t, example(60)), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestARowLongerThanAPage(t *testing.T) {
	long := strings.Repeat("Beschreibung mit vielen Worten. ", 2000)
	if n := pages(t, render(t, sheet(Table{Widths: []float64{60, 0}, Head: []string{"A", "B"}, Rows: [][]Cell{{{{Text: "1"}}, {{Text: long}}}}}))); n < 5 || n > 20 {
		t.Errorf("%d pages", n)
	}
	if n := pages(t, render(t, sheet(Text{Text: long}))); n < 5 || n > 20 {
		t.Errorf("%d pages", n)
	}
}

func TestEmpty(t *testing.T) {
	if n := pages(t, render(t, sheet())); n != 1 {
		t.Errorf("%d pages", n)
	}
	render(t, sheet(Text{Text: "\u0000\ufffd \U0001F600"}, Field{}, Table{Widths: []float64{0}}, Notice{}))
}
