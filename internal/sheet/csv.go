package sheet

import (
	"bytes"
	"encoding/binary"
	"strings"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/js"
)

// csvSheet is the one sheet of a CSV file.
const csvSheet = "csv"

// decodeText reads UTF-8, UTF-16 with a byte order mark (Excel's "Unicode text"), else Windows-1252 (its plain CSV on
// Windows). Binary data, HTML, XML, RTF and web pages saved as .xls are not read as text.
func decodeText(data []byte) (string, error) {
	var text string
	switch {
	case bytes.HasPrefix(data, utf8BOM):
		text = decodeUTF8(data[3:])
	case bytes.HasPrefix(data, []byte{0xff, 0xfe}):
		text = decodeUTF16(data[2:], binary.LittleEndian)
	case bytes.HasPrefix(data, []byte{0xfe, 0xff}):
		text = decodeUTF16(data[2:], binary.BigEndian)
	case utf8.Valid(data):
		text = string(data)
	default:
		text = decodeWindows1252(data)
	}
	head := strings.ToLower(js.Trim(slice16(text, 64)))
	if strings.IndexByte(text, 0) >= 0 || strings.HasPrefix(head, "<") || strings.HasPrefix(head, `{\rtf`) ||
		strings.HasPrefix(head, "%pdf") || strings.HasPrefix(head, "mime-version:") {
		return "", refuse(contract.CostImportErrorCodeUnsupportedType)
	}
	return text, nil
}

// detectDelimiter is the separator that splits the first lines most evenly into more than one field.
func detectDelimiter(text string) rune {
	var lines []string
	var current strings.Builder
	quoted := false
	push := func() {
		if js.Trim(current.String()) != "" {
			lines = append(lines, current.String())
		}
		current.Reset()
	}
	for _, ch := range text {
		if len(lines) >= 30 {
			break
		}
		if ch == '"' {
			quoted = !quoted
		}
		switch {
		case quoted:
		case ch == '\n' || ch == '\r':
			push()
		default:
			current.WriteRune(ch)
		}
	}
	if len(lines) < 30 {
		push()
	}
	best, bestScore := ';', -1
	for _, d := range []rune{';', ',', '\t', '|'} {
		frequency := map[int]int{}
		for _, line := range lines {
			if n := strings.Count(line, string(d)); n > 0 {
				frequency[n]++
			}
		}
		score := 0
		for fields, n := range frequency {
			score = max(score, n*1000+fields)
		}
		if score > bestScore {
			best, bestScore = d, score
		}
	}
	return best
}

// separatorLine reads Excel's `sep=;` first line: the separator and how long the line is.
func separatorLine(text string) (rune, int) {
	if len(text) < 4 || !strings.EqualFold(text[:4], "sep=") {
		return 0, 0
	}
	d, n := utf8.DecodeRuneInString(text[4:])
	if n == 0 || d > 0xffff || d == '\n' || d == '\r' || d == 0x2028 || d == 0x2029 {
		return 0, 0
	}
	rest := text[4+n:]
	switch {
	case strings.HasPrefix(rest, "\n"):
		return d, 4 + n + 1
	case strings.HasPrefix(rest, "\r\n"):
		return d, 4 + n + 2
	}
	return 0, 0
}

// csvCell takes off the apostrophe a CSV writer puts before text a spreadsheet would read as a formula.
func csvCell(raw string, wasQuoted bool) Cell {
	if !wasQuoted {
		raw = js.Trim(raw)
	}
	if js.Trim(raw) == "" {
		return Cell{}
	}
	if len(raw) > 1 && raw[0] == '\'' && strings.IndexByte("=+-@\t\r", raw[1]) >= 0 {
		raw = raw[1:]
	}
	cut := slice16(raw, cellChars)
	if len(cut) < len(raw) {
		// A cut cell must not keep the whole field.
		cut = strings.Clone(cut)
	}
	return Cell{Kind: Text, Text: cut}
}

// width is how many cells there are up to the last value.
func width(cells []Cell) int {
	n := len(cells)
	for n > 0 && cells[n-1].Kind == Empty {
		n--
	}
	return n
}

// readCSV reads the rows that hold a value: RFC 4180 quoting, any line end. More rows than a sheet may have, or a value
// beyond the last column, are refused, never cut off.
func readCSV(data []byte, wanted *string) (*File, error) {
	body, err := decodeText(data)
	if err != nil {
		return nil, err
	}
	delimiter, skip := separatorLine(body)
	if skip > 0 {
		body = body[skip:]
	} else {
		delimiter = detectDelimiter(body)
	}
	var (
		rows   = []Row{}
		index  int
		cells  []Cell
		field  []byte
		quoted bool
		// hasText: a quote opens a quoted field only before anything but white space.
		hasText, wasQuoted, hasValue bool
	)
	sheets := func(n int) []Info { return []Info{{Name: csvSheet, Rows: n}} }
	endField := func() error {
		cell := csvCell(string(field), wasQuoted)
		if cell.Kind != Empty {
			if len(cells) >= maxColumns {
				return &Error{Code: contract.CostImportErrorCodeTooManyColumns, Details: map[string]any{
					"limit": maxColumns, "row": index + 1, "sheets": sheets(len(rows) + 1), "sheet": csvSheet,
				}}
			}
			hasValue = true
		}
		if len(cells) < maxColumns {
			cells = append(cells, cell)
		}
		field, hasText, wasQuoted = field[:0], false, false
		return nil
	}
	endRow := func() error {
		if err := endField(); err != nil {
			return err
		}
		if hasValue {
			rows = append(rows, Row{Index: index, Cells: cells[:width(cells)]})
			if len(rows) > sheetRows {
				return &Error{Code: contract.CostImportErrorCodeTooManyRows, Details: map[string]any{
					"limit": contract.CostImportMaxRows, "sheets": sheets(len(rows)), "sheet": csvSheet,
				}}
			}
			cells = nil
		}
		cells, hasValue = cells[:0], false
		index++
		return nil
	}
	for i := 0; i < len(body); {
		ch, n := utf8.DecodeRuneInString(body[i:])
		at := i
		i += n
		switch {
		case quoted:
			if ch != '"' {
				field = append(field, body[at:i]...)
			} else if i < len(body) && body[i] == '"' {
				field = append(field, '"')
				i++
			} else {
				quoted = false
			}
		case ch == '"' && !hasText:
			quoted, wasQuoted, hasText, field = true, true, true, field[:0]
		case ch == delimiter:
			err = endField()
		case ch == '\r' || ch == '\n':
			if ch == '\r' && i < len(body) && body[i] == '\n' {
				i++
			}
			err = endRow()
		default:
			field = append(field, body[at:i]...)
			hasText = hasText || js.Trim(body[at:i]) != ""
		}
		if err != nil {
			return nil, err
		}
	}
	if len(field) > 0 || len(cells) > 0 || quoted {
		if err := endRow(); err != nil {
			return nil, err
		}
	}
	if wanted != nil && *wanted != csvSheet {
		return nil, &Error{Code: contract.CostImportErrorCodeUnknownSheet, Details: map[string]any{
			"sheets": []string{csvSheet},
		}}
	}
	return &File{
		Format: contract.CostImportFormatCSV, Sheets: sheets(len(rows)), Sheet: csvSheet, Rows: rows,
		Delimiter: string(delimiter),
	}, nil
}
