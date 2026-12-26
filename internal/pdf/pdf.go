// Package pdf lays out the A4 sheets the server hands out: paragraphs, labelled values and tables, one below the other.
// The same input always gives the same bytes.
package pdf

import (
	"bytes"
	_ "embed"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"codeberg.org/go-pdf/fpdf"
)

//go:embed fonts/Roboto-Regular.ttf
var regular []byte

//go:embed fonts/Roboto-Medium.ttf
var medium []byte

const (
	width, height = 595.28, 841.89
	side          = 40.0
	top, bottom   = 40.0, height - 50
	inner         = width - 2*side
	// Of the font size (Roboto's own).
	lineHeight, ascent = 1.171875, 0.927734375
	labelWidth         = 90.0
	cellSide, cellEnd  = 4.0, 4.0
)

type Color struct{ R, G, B int }

var (
	Black Color
	Muted = Color{0x52, 0x52, 0x5b}
	Red   = Color{0xb9, 0x1c, 0x1c}
	grid  = Color{0xd4, 0xd4, 0xd8}
)

// Doc is one sheet or more.
type Doc struct {
	Title string
	// Date (`YYYY-MM-DD`) stands in for the clock: it is the creation date of the file.
	Date       string
	FooterLeft string
	FooterPage func(page, pages int) string
	Blocks     []Block
}

// Block is something that takes the whole width: a Text, a Field, a Table or a Notice.
type Block interface {
	draw(w *writer)
	// start is the height of the part that may not be torn from what stands above it.
	start(w *writer) float64
}

// Text is a paragraph; line breaks in it stay.
type Text struct {
	Text string
	// Size is 10 when it is 0.
	Size                float64
	Bold                bool
	Color               Color
	Above, Below, Inset float64
	// Keep a heading on the page of what follows it.
	KeepWithNext bool
}

// Field is a value with its label on the left.
type Field struct{ Label, Value string }

// Cell is what stands in one cell of a table, one below the other.
type Cell []Text

// Table has its head on every page it covers.
type Table struct {
	// Widths in points without the space between the columns; one of them is 0 and takes the rest.
	Widths []float64
	Head   []string
	Rows   [][]Cell
}

// Notice is a warning in a red frame.
type Notice []Text

type line struct {
	Text
	inset float64
}

type op func(f *fpdf.Fpdf)

type writer struct {
	f     *fpdf.Fpdf
	pages [][]op
	y     float64
}

func (d Doc) Render() ([]byte, error) {
	f := fpdf.New("P", "pt", "A4", "")
	f.SetAutoPageBreak(false, 0)
	f.SetCatalogSort(true)
	created, err := time.Parse(time.DateOnly, d.Date)
	if err != nil {
		return nil, err
	}
	f.SetCreationDate(created)
	f.SetModificationDate(created)
	f.SetTitle(d.Title, true)
	for _, set := range []func(string, bool){f.SetAuthor, f.SetCreator, f.SetProducer} {
		set("hauswart", true)
	}
	f.AddUTF8FontFromBytes("Roboto", "", regular)
	f.AddUTF8FontFromBytes("Roboto", "B", medium)

	w := &writer{f: f}
	w.newPage()
	for i, b := range d.Blocks {
		if t, ok := b.(Text); ok && t.KeepWithNext && i+1 < len(d.Blocks) {
			w.need(w.size(t, inner) + d.Blocks[i+1].start(w))
		}
		b.draw(w)
	}
	for i, page := range w.pages {
		f.AddPage()
		for _, draw := range page {
			draw(f)
		}
		foot := Text{Size: 8, Color: Muted}
		foot.Text = d.FooterLeft
		w.put(foot, side, bottom+16)(f)
		foot.Text = d.FooterPage(i+1, len(w.pages))
		w.put(foot, width-side-w.width(foot), bottom+16)(f)
	}
	var out bytes.Buffer
	err = f.Output(&out)
	return out.Bytes(), err
}

func (w *writer) newPage() {
	w.pages = append(w.pages, nil)
	w.y = top
}

// need starts a new page when h does not fit on this one.
func (w *writer) need(h float64) {
	if w.y+h > bottom && w.y > top {
		w.newPage()
	}
}

func (w *writer) add(o op) {
	last := len(w.pages) - 1
	w.pages[last] = append(w.pages[last], o)
}

func (t Text) size() float64 {
	if t.Size == 0 {
		return 10
	}
	return t.Size
}

func (t Text) lineHeight() float64 { return t.size() * lineHeight }

func (t Text) setFont(f *fpdf.Fpdf) {
	style := ""
	if t.Bold {
		style = "B"
	}
	f.SetFont("Roboto", style, t.size())
}

// put is t, a single line, with its upper left corner at x and y.
func (w *writer) put(t Text, x, y float64) op {
	return func(f *fpdf.Fpdf) {
		t.setFont(f)
		f.SetTextColor(t.Color.R, t.Color.G, t.Color.B)
		f.Text(x, y+t.size()*ascent, t.Text)
	}
}

func rule(x1, y1, x2, y2, thickness float64, c Color) op {
	return func(f *fpdf.Fpdf) {
		f.SetDrawColor(c.R, c.G, c.B)
		f.SetLineWidth(thickness)
		f.Line(x1, y1, x2, y2)
	}
}

func (w *writer) width(t Text) float64 {
	t.setFont(w.f)
	return w.f.GetStringWidth(t.Text)
}

// clean leaves out what has no place on paper: control characters, and what the font files cannot name (emoji).
func clean(text string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\n':
			return r
		case r == '\t' || r == '\u00a0':
			return ' '
		case r > 0xffff || r == utf8.RuneError || unicode.In(r, unicode.Cc, unicode.Cf, unicode.Mn):
			return -1
		}
		return r
	}, text)
}

// lines breaks t so that it fits into width: at spaces, after a hyphen or slash, and inside a word that is too long for a
// line of its own.
func (w *writer) lines(t Text, width float64) []line {
	t.setFont(w.f)
	width -= t.Inset
	var out []line
	add := func(text string) {
		l := line{Text: t, inset: t.Inset}
		l.Text.Text = strings.TrimRight(text, " ")
		out = append(out, l)
	}
	for paragraph := range strings.SplitSeq(clean(t.Text), "\n") {
		current, used := "", 0.0
		for rest := paragraph; rest != ""; {
			word := rest
			if i := strings.IndexAny(rest, " -/"); i >= 0 {
				word = rest[:i+1]
			}
			rest = rest[len(word):]
			for word != "" {
				if used+w.f.GetStringWidth(strings.TrimRight(word, " ")) <= width {
					current += word
					used += w.f.GetStringWidth(word)
					break
				}
				if current != "" {
					add(current)
					current, used = "", 0
					continue
				}
				n := w.fitting(word, width)
				add(word[:n])
				word = word[n:]
			}
		}
		add(current)
	}
	return out
}

// fitting is how many bytes of a word fit into width, at least one character.
func (w *writer) fitting(word string, width float64) int {
	used := 0.0
	for i, r := range word {
		used += w.f.GetStringWidth(string(r))
		if used > width && i > 0 {
			return i
		}
	}
	return len(word)
}

func (w *writer) size(t Text, width float64) float64 {
	return t.Above + float64(len(w.lines(t, width)))*t.lineHeight() + t.Below
}

func (t Text) start(*writer) float64 { return t.Above + t.lineHeight() }

func (t Text) draw(w *writer) { w.paragraph(t, inner) }

func (w *writer) paragraph(t Text, width float64) {
	w.y += t.Above
	for _, l := range w.lines(t, width) {
		w.need(l.lineHeight())
		w.add(w.put(l.Text, side+l.inset, w.y))
		w.y += l.lineHeight()
	}
	w.y += t.Below
}

func (Field) start(*writer) float64 { return 1 + Text{}.lineHeight() }

func (f Field) draw(w *writer) {
	w.y++
	label, value := w.lines(Text{Text: f.Label, Color: Muted}, labelWidth), w.lines(Text{Text: f.Value}, inner-labelWidth)
	for i := range max(len(label), len(value)) {
		w.need(Text{}.lineHeight())
		if i < len(label) {
			w.add(w.put(label[i].Text, side, w.y))
		}
		if i < len(value) {
			w.add(w.put(value[i].Text, side+labelWidth, w.y))
		}
		w.y += Text{}.lineHeight()
	}
}

const noticePad = 10.0

func (n Notice) start(w *writer) float64 { return noticePad + n.height(w) }

func (n Notice) height(w *writer) float64 {
	h := 2 * noticePad
	for _, t := range n {
		h += w.size(t, inner-2*noticePad)
	}
	return h
}

func (n Notice) draw(w *writer) {
	h := n.height(w)
	w.need(noticePad + h)
	w.y += noticePad
	y := w.y
	w.y += noticePad
	for _, t := range n {
		t.Inset += noticePad
		w.paragraph(t, inner-noticePad)
	}
	w.y = y + h
	w.add(func(f *fpdf.Fpdf) {
		f.SetDrawColor(Red.R, Red.G, Red.B)
		f.SetLineWidth(1.5)
		f.Rect(side, y, inner, h, "D")
	})
}

func (t Table) columns() []float64 {
	rest := inner
	for _, c := range t.Widths {
		rest -= c + 2*cellSide
	}
	out := make([]float64, len(t.Widths))
	for i, c := range t.Widths {
		if out[i] = c; c == 0 {
			out[i] = rest
		}
	}
	return out
}

func (t Table) head() []Cell {
	cells := make([]Cell, len(t.Head))
	for i, text := range t.Head {
		cells[i] = Cell{{Text: text, Bold: true, Size: 9, Color: Muted}}
	}
	return cells
}

// row is a table row broken into lines.
type row [][]line

func (w *writer) row(cells []Cell, columns []float64) row {
	out := make(row, len(cells))
	for i, cell := range cells {
		for _, t := range cell {
			if t.Size == 0 {
				t.Size = 9
			}
			out[i] = append(out[i], w.lines(t, columns[i])...)
		}
	}
	return out
}

func (r row) height() float64 {
	h := 0.0
	for _, cell := range r {
		sum := 0.0
		for _, l := range cell {
			sum += l.lineHeight()
		}
		h = max(h, sum)
	}
	return h + 2*cellEnd
}

// place draws as much of the row as the page holds and leaves the rest in it.
func (r row) place(w *writer, columns []float64) (done bool) {
	done = true
	from, end := w.y+cellEnd, w.y
	x := side
	for i := range r {
		y, n := from, 0
		for _, l := range r[i] {
			if y+l.lineHeight()+cellEnd > bottom && y > top+100 {
				done = false
				break
			}
			w.add(w.put(l.Text, x+cellSide+l.inset, y))
			y += l.lineHeight()
			n++
		}
		r[i] = r[i][n:]
		end = max(end, y)
		x += columns[i] + 2*cellSide
	}
	w.y = end + cellEnd
	return done
}

func (t Table) start(w *writer) float64 {
	columns := t.columns()
	h := w.row(t.head(), columns).height()
	if len(t.Rows) > 0 {
		h += min(w.row(t.Rows[0], columns).height(), 100)
	}
	return h
}

func (t Table) draw(w *writer) {
	columns := t.columns()
	head := func() {
		w.row(t.head(), columns).place(w, columns)
	}
	line := func() { w.add(rule(side, w.y, side+inner, w.y, 0.5, grid)) }
	w.need(t.start(w))
	if len(t.Head) > 0 {
		head()
	}
	for i, cells := range t.Rows {
		r := w.row(cells, columns)
		if h := r.height(); w.y+h > bottom && h < (bottom-top)/2 {
			w.newPage()
			head()
		}
		if i > 0 || len(t.Head) > 0 {
			line()
		}
		for !r.place(w, columns) {
			w.newPage()
			head()
			line()
		}
	}
}
