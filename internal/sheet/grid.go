package sheet

import (
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/js"
)

// countColumns is how far a row is looked through for a value when the rows of a sheet are counted.
const countColumns = 4 * maxColumns

// grid holds the cells of one sheet of a workbook. Rows are sparse: a file can put one cell far to the right in each of
// hundreds of thousands of rows.
type grid struct{ rows map[int]*gridRow }

type gridRow struct {
	// cells are those of the columns that are read, in the order of the columns.
	cells []placed
	// beyond are the columns past the last one read that hold a value.
	beyond map[int]bool
}

type placed struct {
	column int
	cell   Cell
}

// set puts a cell in its place; a later one replaces what was there.
func (g *grid) set(r, c int, cell Cell) {
	if g.rows == nil {
		g.rows = map[int]*gridRow{}
	}
	row := g.rows[r]
	if row == nil {
		row = &gridRow{}
		g.rows[r] = row
	}
	if c >= maxColumns {
		if cell.Kind == Empty {
			delete(row.beyond, c)
			return
		}
		if row.beyond == nil {
			row.beyond = map[int]bool{}
		}
		row.beyond[c] = true
		return
	}
	at, found := slices.BinarySearchFunc(row.cells, c, func(p placed, c int) int { return p.column - c })
	if found {
		row.cells[at].cell = cell
		return
	}
	row.cells = slices.Insert(row.cells, at, placed{c, cell})
}

// holds says whether a cell was put there.
func (g *grid) holds(r, c int) bool {
	row := g.rows[r]
	if row == nil {
		return false
	}
	_, found := slices.BinarySearchFunc(row.cells, c, func(p placed, c int) int { return p.column - c })
	return found || row.beyond[c]
}

// width is how many cells there are up to the last value of the columns that are read.
func (r *gridRow) width() int {
	for _, p := range slices.Backward(r.cells) {
		if p.cell.Kind != Empty {
			return p.column + 1
		}
	}
	return 0
}

// count is how many rows hold a value.
func (g *grid) count() int {
	if g == nil {
		return 0
	}
	n := 0
	for _, row := range g.rows {
		near := func(c int) bool { return c < countColumns }
		if row.width() > 0 || slices.ContainsFunc(slices.Collect(maps.Keys(row.beyond)), near) {
			n++
		}
	}
	return n
}

// extract is the rows that are read: at most sheetRows of them with a value, and no value past the last column.
func (g *grid) extract() ([]Row, error) {
	out := []Row{}
	if g == nil {
		return out, nil
	}
	for _, r := range slices.Sorted(maps.Keys(g.rows)) {
		row := g.rows[r]
		if len(row.beyond) > 0 {
			return nil, &Error{Code: contract.CostImportErrorCodeTooManyColumns, Details: map[string]any{
				"limit": maxColumns, "row": r + 1,
			}}
		}
		n := row.width()
		if n == 0 {
			continue
		}
		cells := make([]Cell, n)
		for _, p := range row.cells {
			if p.column < n {
				cells[p.column] = p.cell
			}
		}
		out = append(out, Row{Index: r, Cells: cells})
		if len(out) > sheetRows {
			return nil, &Error{Code: contract.CostImportErrorCodeTooManyRows, Details: map[string]any{
				"limit": contract.CostImportMaxRows,
			}}
		}
	}
	return out, nil
}

// book is a workbook as read, before a sheet is chosen.
type book struct {
	names    []string
	hidden   []bool
	grids    []*grid
	date1904 bool
	// hiddenRows are the hidden rows of each sheet, from 1.
	hiddenRows []map[int]bool
}

// chooseSheet takes the sheet a request names (exactly, else without regard to case), else the first visible one that
// holds a value.
func chooseSheet(sheets []Info, wanted *string) (int, error) {
	if wanted != nil {
		at := slices.IndexFunc(sheets, func(s Info) bool { return s.Name == *wanted })
		if at < 0 {
			key := strings.ToLower(js.Trim(*wanted))
			at = slices.IndexFunc(sheets, func(s Info) bool { return strings.ToLower(js.Trim(s.Name)) == key })
		}
		if at < 0 {
			names := make([]string, len(sheets))
			for i, s := range sheets {
				names[i] = s.Name
			}
			return 0, &Error{Code: contract.CostImportErrorCodeUnknownSheet, Details: map[string]any{"sheets": names}}
		}
		return at, nil
	}
	at := slices.IndexFunc(sheets, func(s Info) bool { return !s.Hidden && s.Rows > 0 })
	if at < 0 {
		at = slices.IndexFunc(sheets, func(s Info) bool { return !s.Hidden })
	}
	if at < 0 && len(sheets) == 0 {
		return 0, unreadable()
	}
	return max(at, 0), nil
}

func (b *book) file(format string, wanted *string) (*File, error) {
	sheets := make([]Info, len(b.names))
	for i, name := range b.names {
		sheets[i] = Info{Name: name, Hidden: i < len(b.hidden) && b.hidden[i], Rows: b.grids[i].count()}
	}
	at, err := chooseSheet(sheets, wanted)
	if err != nil {
		return nil, err
	}
	// The TypeScript server took no answer with more sheets or longer names than these.
	if len(sheets) > maxSheets || slices.ContainsFunc(sheets, func(s Info) bool { return units(s.Name) > 1024 }) {
		if _, err := b.grids[at].extract(); err != nil {
			return nil, overCap(err, sheets, at)
		}
		return nil, unreadable()
	}
	rows, err := b.grids[at].extract()
	if err != nil {
		return nil, overCap(err, sheets, at)
	}
	if at < len(b.hiddenRows) {
		for i := range rows {
			rows[i].Hidden = b.hiddenRows[at][rows[i].Index+1]
		}
	}
	return &File{Format: format, Sheets: sheets, Sheet: sheets[at].Name, Rows: rows, Date1904: b.date1904}, nil
}

// overCap names the other sheets in the refusal of one over a cap, so another one can be picked.
func overCap(err error, sheets []Info, at int) error {
	if refused, ok := errors.AsType[*Error](err); ok {
		refused.Details["sheets"], refused.Details["sheet"] = sheets, sheets[at].Name
	}
	return err
}
