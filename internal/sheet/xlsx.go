package sheet

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/js"
)

/*
 * Of an xlsx only the workbook, its relationships, the styles, the shared strings and the worksheets are unpacked, and of
 * those only the elements of the spreadsheet namespaces that carry a value. The TypeScript parser wrote these parts
 * anew for SheetJS and capped the size of what it wrote; that size is still counted, so the same files are refused.
 */

var (
	sheetNamespaces = []string{
		"http://schemas.openxmlformats.org/spreadsheetml/2006/main",
		"http://purl.oclc.org/ooxml/spreadsheetml/main",
	}
	packageNamespaces  = []string{"http://schemas.openxmlformats.org/package/2006/relationships"}
	documentNamespaces = []string{
		"http://schemas.openxmlformats.org/officeDocument/2006/relationships",
		"http://purl.oclc.org/ooxml/officeDocument/relationships",
	}

	isoDate    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}`)
	uriScheme  = regexp.MustCompile(`^[a-zA-Z]+:`)
	escapeCode = regexp.MustCompile(`_x[0-9a-fA-F]{4}_`)
)

const (
	xlsxColumns = 16_384
	xlsxRows    = 1_048_576
	// maxTextDepth is how deep elements inside a string are followed: a run and its properties need two.
	maxTextDepth = 16
)

func rootOf(xml, local string, namespaces []string) (*xmlReader, error) {
	r := &xmlReader{xml: xml}
	for {
		t, err := r.next()
		switch {
		case err != nil:
			return nil, err
		case t == tokenEnd:
			return nil, unreadable()
		case t == tokenOpen:
			if r.local() != local || !slices.Contains(namespaces, r.namespace()) {
				return nil, unreadable()
			}
			return r, nil
		}
	}
}

// eachChild calls child for every element directly inside the one just opened that is in one of these namespaces. What
// child does not read to its end is skipped.
func (r *xmlReader) eachChild(namespaces []string, child func(local string) error) error {
	depth := len(r.stack)
	if r.selfClosing {
		_, err := r.next()
		return err
	}
	for {
		t, err := r.next()
		switch {
		case err != nil:
			return err
		case t == tokenEnd:
			return unreadable()
		case t == tokenClose && len(r.stack) < depth:
			return nil
		case t == tokenOpen && len(r.stack) == depth+1:
			if slices.Contains(namespaces, r.namespace()) {
				if err := child(r.local()); err != nil {
					return err
				}
			}
			if len(r.stack) > depth {
				if err := r.skipElement(); err != nil {
					return err
				}
			}
		}
	}
}

// textOf is the text directly inside the element just opened.
func (r *xmlReader) textOf() (string, error) {
	if r.selfClosing {
		_, err := r.next()
		return "", err
	}
	depth := len(r.stack)
	var text strings.Builder
	for {
		t, err := r.next()
		switch {
		case err != nil:
			return "", err
		case t == tokenEnd:
			return "", unreadable()
		case t == tokenClose && len(r.stack) < depth:
			return text.String(), nil
		case t == tokenText && len(r.stack) == depth:
			text.WriteString(r.content())
		}
	}
}

// richTextOf reads a shared or inline string: a first child t is the whole text, else the t of every run outside phonetic
// runs together, and nothing without either.
func (r *xmlReader) richTextOf() (string, error) {
	first, hasPlain, hasRun := true, false, false
	var plain string
	var runs strings.Builder
	var collect func(local string, phonetic bool, depth int) error
	collect = func(local string, phonetic bool, depth int) error {
		if local == "t" {
			text, err := r.textOf()
			if !phonetic {
				runs.WriteString(text)
			}
			return err
		}
		if depth > maxTextDepth {
			return unreadable()
		}
		hasRun = hasRun || local == "r"
		phonetic = phonetic || local == "rPh"
		return r.eachChild(sheetNamespaces, func(inner string) error { return collect(inner, phonetic, depth+1) })
	}
	err := r.eachChild(sheetNamespaces, func(local string) (err error) {
		if first && local == "t" {
			plain, err = r.textOf()
			hasPlain = true
		} else if !hasPlain {
			err = collect(local, false, 1)
		}
		first = false
		return err
	})
	switch {
	case hasPlain:
		return plain, err
	case hasRun:
		return runs.String(), err
	}
	return "", err
}

// writtenBudget is what is left of writtenChars.
type writtenBudget int

func (b *writtenBudget) spend(n int) error {
	if *b -= writtenBudget(n); *b < 0 {
		return tooLarge("unzipped")
	}
	return nil
}

// escapedUnits is how long a text is once `&`, `<` and `>` are escaped.
func escapedUnits(s string) int {
	return units(s) + 4*strings.Count(s, "&") + 3*(strings.Count(s, "<")+strings.Count(s, ">"))
}

// clip keeps as much of a text as it takes to have cellChars of it once it is decoded: `\r\n` and `_xHHHH_` make it
// shorter.
func clip(text string) string {
	if len(text) <= 2*cellChars || units(text) <= 2*cellChars {
		return text
	}
	if coded := slice16(text, 7*cellChars); strings.Contains(coded, "_x") {
		return coded
	}
	return slice16(text, 2*cellChars)
}

// digits reads a number of at most n digits and nothing else.
func digits(s string, n int) (int, bool) {
	if s == "" || len(s) > n {
		return 0, false
	}
	v := 0
	for i := range len(s) {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
		v = v*10 + int(s[i]-'0')
	}
	return v, true
}

type sheetEntry struct{ name, state, rid string }

// readWorkbookPart reads the sheets the workbook lists and whether its dates count from 1904.
func readWorkbookPart(xml string) (sheets []sheetEntry, date1904 bool, err error) {
	r, err := rootOf(xml, "workbook", sheetNamespaces)
	if err != nil {
		return nil, false, err
	}
	err = r.eachChild(sheetNamespaces, func(local string) error {
		switch local {
		case "workbookPr":
			flag, _ := r.attr("date1904")
			date1904 = flag == "1" || flag == "true"
		case "sheets":
			return r.eachChild(sheetNamespaces, func(local string) error {
				if local != "sheet" {
					return nil
				}
				name, _ := r.attr("name")
				state, _ := r.attr("state")
				sheets = append(sheets, sheetEntry{name, state, r.attrIn("id", documentNamespaces)})
				if len(sheets) > 4*maxSheets {
					return tooLarge("sheets")
				}
				return nil
			})
		}
		return nil
	})
	return sheets, date1904, err
}

type relationship struct {
	id, kind, target string
	external         bool
}

// readRelationships reads the relationships of the workbook, the first of each id.
func readRelationships(xml string) ([]relationship, error) {
	if js.Trim(xml) == "" {
		return nil, nil
	}
	r, err := rootOf(xml, "Relationships", packageNamespaces)
	if err != nil {
		return nil, err
	}
	var out []relationship
	seen := map[string]bool{}
	err = r.eachChild(packageNamespaces, func(local string) error {
		if local != "Relationship" {
			return nil
		}
		id, ok := r.attr("Id")
		if !ok || seen[id] {
			return nil
		}
		seen[id] = true
		kind, _ := r.attr("Type")
		target, _ := r.attr("Target")
		mode, _ := r.attr("TargetMode")
		out = append(out, relationship{id, kind, target, mode == "External"})
		if len(out) > 4*zipEntries {
			return unreadable()
		}
		return nil
	})
	return out, err
}

// partOf is a relationship target as a part name: relative to xl/ unless absolute; false for one leaving the package.
func partOf(target string) (string, bool) {
	path := js.Trim(target)
	if path == "" || strings.Contains(path, `\`) || uriScheme.MatchString(path) {
		return "", false
	}
	full, absolute := strings.CutPrefix(path, "/")
	if !absolute {
		full = "xl/" + path
	}
	var segments []string
	for segment := range strings.SplitSeq(full, "/") {
		switch segment {
		case "", ".":
		case "..":
			return "", false
		default:
			segments = append(segments, segment)
		}
	}
	return strings.ToLower(strings.Join(segments, "/")), true
}

// partByType is the part of the first relationship of a type.
func partByType(rels []relationship, suffix string) (string, bool) {
	for _, rel := range rels {
		if !rel.external && strings.HasSuffix(rel.kind, suffix) {
			return partOf(rel.target)
		}
	}
	return "", false
}

type worksheetPart struct {
	name, part string
	hidden     bool
}

// worksheetsOf are the sheets that are worksheets of this package, each with a part and a name of its own.
func worksheetsOf(entries []sheetEntry, rels []relationship) ([]worksheetPart, error) {
	var out []worksheetPart
	parts, names := map[string]bool{}, map[string]bool{}
	for _, entry := range entries {
		at := slices.IndexFunc(rels, func(r relationship) bool { return r.id == entry.rid })
		if at < 0 || rels[at].external || !strings.HasSuffix(rels[at].kind, "/worksheet") {
			continue
		}
		part, ok := partOf(rels[at].target)
		if !ok {
			continue
		}
		// Two names are the same when they differ in case only or once their _xHHHH_ codes are read.
		key := strings.ToLower(joinPairs(escapeCode.ReplaceAllStringFunc(entry.name, func(code string) string {
			if code[1] != 'x' {
				return code
			}
			return string(appendUnit(nil, hexValue(code[2:6])))
		})))
		if !strings.HasPrefix(part, "xl/worksheets/") || !strings.HasSuffix(part, ".xml") || parts[part] ||
			js.Trim(entry.name) == "" || names[key] {
			return nil, unreadable()
		}
		parts[part], names[key] = true, true
		out = append(out, worksheetPart{joinPairs(entry.name), part, entry.state == "hidden" || entry.state == "veryHidden"})
		if len(out) > maxSheets {
			return nil, tooLarge("sheets")
		}
	}
	if len(out) == 0 {
		return nil, unreadable()
	}
	return out, nil
}

// readStyles gives how a number in each cell format is read.
func readStyles(xml string, budget *writtenBudget) ([]Kind, error) {
	r, err := rootOf(xml, "styleSheet", sheetNamespaces)
	if err != nil {
		return nil, err
	}
	var formats []numberFormat
	var cells []int
	seenFormats, seenCells := false, false
	err = r.eachChild(sheetNamespaces, func(local string) error {
		switch {
		case local == "numFmts" && !seenFormats:
			seenFormats = true
			return r.eachChild(sheetNamespaces, func(local string) error {
				if local != "numFmt" {
					return nil
				}
				id, _ := r.attr("numFmtId")
				code, _ := r.attr("formatCode")
				if len(formats) >= numberFormats || units(code) > 1000 {
					return tooLarge("styles")
				}
				n, ok := digits(id, 5)
				if !ok {
					return nil
				}
				formats = append(formats, numberFormat{n, code})
				quotes := strings.Count(code, `"`) + strings.Count(code, "'")
				return budget.spend(len(`<numFmt numFmtId="" formatCode=""/>`) + len(strconv.Itoa(n)) +
					escapedUnits(code) + 5*quotes)
			})
		case local == "cellXfs" && !seenCells:
			seenCells = true
			return r.eachChild(sheetNamespaces, func(local string) error {
				if local != "xf" {
					return nil
				}
				if len(cells) >= cellFormats {
					return tooLarge("styles")
				}
				id, _ := r.attr("numFmtId")
				n, ok := digits(id, 5)
				cells = append(cells, n)
				if !ok {
					return budget.spend(len(`<xf/>`))
				}
				return budget.spend(len(`<xf numFmtId=""/>`) + len(strconv.Itoa(n)))
			})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return kindsOf(formats, cells), nil
}

type sharedString struct {
	cell   Cell
	valued bool
}

func readStrings(xml string, budget *writtenBudget) ([]sharedString, error) {
	r, err := rootOf(xml, "sst", sheetNamespaces)
	if err != nil {
		return nil, err
	}
	var texts []string
	err = r.eachChild(sheetNamespaces, func(local string) error {
		if local != "si" {
			return nil
		}
		if len(texts) >= maxStrings {
			return tooLarge("strings")
		}
		text, err := r.richTextOf()
		texts = append(texts, clip(text))
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([]sharedString, len(texts))
	for i, text := range texts {
		if err := budget.spend(len(`<si><t></t></si>`) + escapedUnits(text)); err != nil {
			return nil, err
		}
		out[i] = sharedString{textCell(plainText(text)), js.Trim(text) != ""}
	}
	return out, nil
}

// xlsxParts is what the worksheets of a workbook share while they are read.
type xlsxParts struct {
	shared []sharedString
	kinds  []Kind
	budget writtenBudget
	// cells counts those of all sheets.
	cells int
}

type worksheet struct {
	*xlsxParts
	reader *xmlReader
	grid   *grid
	hidden map[int]bool
	// row is the number of the last row, last the position of the last cell, row by column.
	row, last int
}

// cellPieces is what is read of a <c>.
type cellPieces struct {
	kind, value, inline string
	// style is its cell format, when it names one.
	style  int
	styled bool
}

// readSheet reads one worksheet and the numbers of its hidden rows. Rows and cells have to be in order, which also
// refuses two cells in one place without remembering any position.
func (x *xlsxParts) readSheet(xml string) (*grid, map[int]bool, error) {
	r, err := rootOf(xml, "worksheet", sheetNamespaces)
	if err != nil {
		return nil, nil, err
	}
	w := &worksheet{xlsxParts: x, reader: r, grid: &grid{}, hidden: map[int]bool{}, last: -1}
	sheetData := 0
	err = r.eachChild(sheetNamespaces, func(local string) error {
		if local != "sheetData" {
			return nil
		}
		if sheetData++; sheetData > 1 {
			return unreadable()
		}
		return r.eachChild(sheetNamespaces, func(local string) error {
			if local != "row" {
				return nil
			}
			return w.readRow()
		})
	})
	return w.grid, w.hidden, err
}

// parseRef reads a cell reference as B7: the column from 0 and the row from 1.
func parseRef(ref string) (column, row int, ok bool) {
	at := 0
	for ; at < len(ref) && at < 3 && ref[at] >= 'A' && ref[at] <= 'Z'; at++ {
		column = column*26 + int(ref[at]-'A'+1)
	}
	row, ok = digits(ref[at:], 7)
	if at == 0 || !ok || ref[at] == '0' || column > xlsxColumns || row > xlsxRows {
		return 0, 0, false
	}
	return column - 1, row, true
}

func (w *worksheet) readRow() error {
	r := w.reader
	if number, ok := r.attr("r"); !ok {
		w.row++
	} else {
		n, ok := digits(number, 7)
		if !ok || number[0] == '0' || n <= w.row {
			return unreadable()
		}
		w.row = n
	}
	if w.row > xlsxRows {
		return unreadable()
	}
	row := w.row
	hidden, _ := r.attr("hidden")
	column, beyond, written := -1, false, false
	err := r.eachChild(sheetNamespaces, func(local string) error {
		if local != "c" {
			return nil
		}
		cellRow := row
		if ref, ok := r.attr("r"); !ok {
			column++
		} else if column, cellRow, ok = parseRef(ref); !ok {
			return unreadable()
		}
		position := cellRow*xlsxColumns + column
		if column >= xlsxColumns || position <= w.last {
			return unreadable()
		}
		w.last = position
		pieces, err := w.pieces()
		if err != nil || column >= maxColumns && beyond {
			return err
		}
		cell, valued, length, ok := w.value(pieces)
		if !ok {
			return nil
		}
		// Of the columns past the last one read, the first value of a row is all there is to know.
		if column >= maxColumns {
			if !valued {
				return nil
			}
			beyond = true
		}
		if w.cells++; w.cells > maxCells {
			return tooLarge("cells")
		}
		place := min(column, maxColumns)
		length += len(`<c r="A"`) + len(strconv.Itoa(cellRow))
		if place >= 26 {
			length++
		}
		if pieces.styled {
			length += len(` s=""`) + len(strconv.Itoa(pieces.style))
		}
		if err := w.budget.spend(length); err != nil {
			return err
		}
		w.grid.set(cellRow-1, place, cell)
		written = true
		return nil
	})
	if err != nil || !written {
		return err
	}
	if hidden == "1" || hidden == "true" {
		w.hidden[row] = true
	}
	return w.budget.spend(len(`<row r="">`) + len(strconv.Itoa(row)))
}

func (w *worksheet) pieces() (cellPieces, error) {
	r := w.reader
	p := cellPieces{kind: "n"}
	if style, ok := r.attr("s"); ok {
		if n, ok := digits(style, 5); ok && n < len(w.kinds) {
			p.style, p.styled = n, true
		}
	}
	if kind, ok := r.attr("t"); ok {
		p.kind = kind
	}
	err := r.eachChild(sheetNamespaces, func(local string) (err error) {
		switch local {
		case "v":
			p.value, err = r.textOf()
		case "is":
			p.inline, err = r.richTextOf()
		}
		return err
	})
	return p, err
}

func inlineCell(text string) (Cell, bool, int, bool) {
	cut := clip(text)
	return textCell(plainText(cut)), js.Trim(text) != "", len(` t="inlineStr"><is><t></t></is></c>`) + escapedUnits(cut), true
}

func failedCell(code string) (Cell, bool, int, bool) {
	return Cell{Kind: Failed}, true, len(` t="e"><v></v></c>`) + len(code), true
}

// value is what the importer makes of a <c>: the value, whether it counts as one of its row, and how long it would be
// written out after its reference and style. ok is false for a cell that holds nothing at all.
func (w *worksheet) value(p cellPieces) (cell Cell, valued bool, length int, ok bool) {
	switch p.kind {
	case "inlineStr":
		return inlineCell(p.inline)
	case "s":
		if p.value == "" {
			break
		}
		index, ok := digits(js.Trim(p.value), 9)
		if !ok || index >= len(w.shared) {
			return failedCell("#REF!")
		}
		shared := w.shared[index]
		return shared.cell, shared.valued, len(` t="s"><v></v></c>`) + len(strconv.Itoa(index)), true
	case "str":
		text := clip(p.value)
		return textCell(formulaText(text)), js.Trim(text) != "", len(` t="str"><v></v></c>`) + escapedUnits(text), true
	case "b":
		cell = Cell{Kind: Bool}
		if p.value == "1" || p.value == "true" {
			cell.Num = 1
		}
		return cell, true, len(` t="b"><v>0</v></c>`), true
	case "e":
		return Cell{Kind: Failed}, true, len(` t="e"><v></v></c>`) + escapedUnits(slice16(p.value, 64)), true
	case "d":
		// The calendar date as written: an offset never moves it to another day.
		if date := isoDate.FindString(js.Trim(p.value)); date != "" {
			return inlineCell(date)
		}
		return failedCell("#VALUE!")
	case "n":
		if p.value == "" {
			break
		}
		// An xsd:double without INF and NaN: ParseFloat takes exactly these among texts of these characters.
		text := js.Trim(p.value)
		if len(text) > 64 || strings.Trim(text, "0123456789.eE+-") != "" {
			return failedCell("#VALUE!")
		}
		n, err := strconv.ParseFloat(text, 64)
		if err != nil {
			return failedCell("#VALUE!")
		}
		if n == 0 {
			n = 0 // -0 is written 0
		}
		cell = Cell{Kind: Number, Num: n}
		if p.styled {
			cell.Kind = w.kinds[p.style]
		}
		return cell, true, len(`><v></v></c>`) + len(js.String(n)), true
	}
	return Cell{}, false, 0, false
}

func readXlsx(data []byte) (*book, error) {
	a, err := openArchive(data)
	if err != nil {
		return nil, err
	}
	if _, ok := a.parts["xl/workbook.xml"]; !ok {
		return nil, refuse(contract.CostImportErrorCodeUnsupportedType)
	}
	workbook, _, err := a.read("xl/workbook.xml", smallPartBytes)
	if err != nil {
		return nil, err
	}
	listed, date1904, err := readWorkbookPart(workbook)
	if err != nil {
		return nil, err
	}
	related, _, err := a.read("xl/_rels/workbook.xml.rels", smallPartBytes)
	if err != nil {
		return nil, err
	}
	rels, err := readRelationships(related)
	if err != nil {
		return nil, err
	}
	sheets, err := worksheetsOf(listed, rels)
	if err != nil {
		return nil, err
	}
	parts := &xlsxParts{budget: writtenChars}
	if name, ok := partByType(rels, "/styles"); ok {
		text, found, err := a.read(name, smallPartBytes)
		if err == nil && found {
			parts.kinds, err = readStyles(text, &parts.budget)
		}
		if err != nil {
			return nil, err
		}
	}
	if name, ok := partByType(rels, "/sharedStrings"); ok {
		text, found, err := a.read(name, partBytes)
		if err == nil && found {
			parts.shared, err = readStrings(text, &parts.budget)
		}
		if err != nil {
			return nil, err
		}
	}
	out := &book{date1904: date1904}
	for _, sheet := range sheets {
		text, found, err := a.read(sheet.part, partBytes)
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, unreadable()
		}
		grid, hidden, err := parts.readSheet(text)
		if err != nil {
			return nil, err
		}
		out.names = append(out.names, sheet.name)
		out.hidden = append(out.hidden, sheet.hidden)
		out.grids = append(out.grids, grid)
		out.hiddenRows = append(out.hiddenRows, hidden)
	}
	return out, nil
}
