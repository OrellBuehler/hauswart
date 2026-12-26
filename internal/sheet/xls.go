package sheet

import (
	"maps"
	"math"
	"slices"
	"unicode/utf16"

	"github.com/orellbuehler/hauswart/internal/contract"
)

/*
 * The BIFF records of a legacy workbook, read as SheetJS reads them: only what gives a cell its value, a sheet its name or
 * a number its format. BIFF 2 to 4, which predate the compound file, are not read.
 */

const (
	recordEOF     = 0x000a
	biffChartType = 0x20
)

// parsedRecords are the records SheetJS reads; only these take their CONTINUE records with them. In order.
var parsedRecords = []int{
	0x0000, 0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x0009, 0x000a, 0x000c, 0x000d, 0x000e, 0x000f, 0x0010,
	0x0011, 0x0012, 0x0013, 0x0014, 0x0015, 0x0016, 0x0017, 0x0018, 0x0019, 0x001c, 0x001e, 0x0021, 0x0022, 0x0023,
	0x0025, 0x0026, 0x0027, 0x0028, 0x0029, 0x002a, 0x002b, 0x002f, 0x0031, 0x0032, 0x0033, 0x003d, 0x0040, 0x0041,
	0x0042, 0x0043, 0x0044, 0x0055, 0x005c, 0x005d, 0x005f, 0x0063, 0x007d, 0x007f, 0x0080, 0x0081, 0x0082, 0x0083,
	0x0084, 0x0085, 0x008c, 0x008d, 0x008f, 0x0092, 0x009c, 0x00a0, 0x00a1, 0x00bd, 0x00be, 0x00c1, 0x00ca, 0x00d6,
	0x00da, 0x00dd, 0x00e0, 0x00e1, 0x00e2, 0x00e5, 0x00fc, 0x00fd, 0x00ff, 0x013d, 0x0160, 0x0161, 0x01ae, 0x01af,
	0x01b6, 0x01b7, 0x01b8, 0x01ba, 0x01bc, 0x01c0, 0x01c1, 0x01c2, 0x0200, 0x0201, 0x0203, 0x0204, 0x0205, 0x0206,
	0x0207, 0x0208, 0x0209, 0x0218, 0x0221, 0x0223, 0x0225, 0x023e, 0x0243, 0x027e, 0x0406, 0x0409, 0x041e, 0x0443,
	0x04bc, 0x0800, 0x0809, 0x0867, 0x087c, 0x087d, 0x088c, 0x0894, 0x0896, 0x089a, 0x089b, 0x08a3, 0x1026, 0x1044,
	0x105c,
}

func isBOF(id int) bool { return id == 0x0009 || id == 0x0209 || id == 0x0409 || id == 0x0809 }

func isContinue(id int) bool {
	return id == 0x003c || id == 0x043c || id == 0x0812 || id == 0x0875 || id == 0x087f
}

// record is the body of a record with its CONTINUE records, and where each of them starts in it.
type record struct {
	b    []byte
	lens []int
	at   int
}

// slurp takes the body of length bytes at *at and the CONTINUE records after it.
func slurp(data []byte, at *int, length int) (*record, error) {
	cut := func(from, to int) []byte {
		from = min(from, len(data))
		to = max(from, min(to, len(data)))
		return data[from:to:to]
	}
	r := &record{b: cut(*at, *at+length), lens: []int{0}}
	*at += length
	for *at+2 <= len(data) && isContinue(le16(data, *at)) {
		if *at+4 > len(data) {
			*at = len(data)
			break
		}
		id, n := le16(data, *at), le16(data, *at+2)
		start := *at + 4
		switch id {
		case 0x0812:
			start += 4
		case 0x0875, 0x087f:
			start += 12
		}
		r.lens = append(r.lens, len(r.b))
		r.b = append(r.b, cut(start, *at+4+n)...)
		*at += 4 + n
	}
	if len(r.b) < length {
		return nil, unreadable()
	}
	return r, nil
}

// u8 and u16 report whether the bytes are there; u32 counts missing ones as 0.
func (r *record) u8() (int, bool) {
	v, ok := 0, r.at < len(r.b)
	if ok {
		v = int(r.b[r.at])
	}
	r.at++
	return v, ok
}

func (r *record) u16() (int, bool) {
	v, ok := 0, r.at+2 <= len(r.b)
	if ok {
		v = le16(r.b, r.at)
	}
	r.at += 2
	return v, ok
}

func (r *record) u32() int {
	v := int(uint32(int32At(r.b, r.at)))
	r.at += 4
	return v
}

// rk is a number packed into four bytes: the upper half of a double or a 30-bit integer, maybe in hundredths.
func (r *record) rk() float64 {
	if r.at+4 > len(r.b) {
		r.at += 4
		return math.NaN()
	}
	v := le32(r.b, r.at)
	r.at += 4
	n := float64(int32(v) >> 2)
	if v&2 == 0 {
		n = math.Float64frombits(uint64(v&^3) << 32)
	}
	if v&1 != 0 {
		n /= 100
	}
	return n
}

// chars reads n characters: a CONTINUE record inside a string starts with a byte that says how wide they go on. What
// lies past the end reads as NUL, of which no more are made than a cell keeps.
func (r *record) chars(n int, wide bool) string {
	var out []uint16
	padding := 0
	for i := range n {
		for _, found := slices.BinarySearch(r.lens, r.at); found; _, found = slices.BinarySearch(r.lens, r.at) {
			flag, _ := r.u8()
			wide = flag != 0
		}
		if r.at >= len(r.b) {
			if padding++; padding > cellChars {
				step := 1
				if wide {
					step = 2
				}
				r.at += step * (n - i)
				break
			}
		}
		var u int
		if wide {
			u, _ = r.u16()
		} else {
			u, _ = r.u8()
		}
		out = append(out, uint16(u))
	}
	return string(utf16.Decode(out))
}

type xlsCell struct {
	row, col, xf int
	// placed: the record was long enough to say where the cell is.
	placed bool
}

// cell reads the position and format that start a cell record of this length.
func (r *record) cell(length int) xlsCell {
	row, hasRow := r.u16()
	col, hasCol := r.u16()
	c := xlsCell{row: row, col: col, placed: hasRow && hasCol}
	if length == 7 {
		flags, _ := r.u8()
		c.xf = flags & 0x3f
		r.at += 2
	} else if xf, ok := r.u16(); ok {
		c.xf = xf
	} else {
		c.xf = -1
	}
	return c
}

type boundSheet struct {
	name   string
	hidden bool
}

type xlsReader struct {
	biff      int
	biffGuess bool
	depth     int

	// The substream that is being read.
	out                *grid
	current            string
	chart, sheetHidden bool
	// hasRange is set by the first cell or declared range and never taken back; rows and cols are its extent.
	hasRange    bool
	rows, cols  int
	lastFormula *xlsCell

	// directory are the sheets by the offset their substream starts at.
	directory   map[int]boundSheet
	sheets      map[string]*grid
	hidden      []bool
	preamble    *grid
	preambleRef bool
	date1904    bool

	formats map[int]string
	kinds   map[string]Kind
	xfs     []int
	strings []Cell
}

// add puts a cell into the sheet; one of a nested substream is dropped.
func (x *xlsReader) add(at xlsCell, cell Cell) {
	if x.depth > 1 {
		return
	}
	x.hasRange = true
	if at.placed {
		x.rows, x.cols = max(x.rows, at.row+1), max(x.cols, at.col+1)
		x.out.set(at.row, at.col, cell)
	}
}

func (x *xlsReader) number(xf int, n float64) Cell {
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return Cell{Kind: Failed}
	}
	id := 0
	if xf >= 0 && xf < len(x.xfs) {
		id = x.xfs[xf]
	}
	format, ok := x.formats[id]
	if !ok {
		format = "General"
	}
	kind, ok := x.kinds[format]
	if !ok {
		kind = kindOfFormat(format)
		x.kinds[format] = kind
	}
	return Cell{Kind: kind, Num: n}
}

// characters reads the n characters of an XLUnicodeStringNoCch; known is false when the record ended before n.
func (x *xlsReader) characters(r *record, n int, known bool) (string, error) {
	wide := false
	if x.biff == 8 {
		flag, ok := r.u8()
		wide = !ok || flag != 0
	}
	switch {
	case known:
		return r.chars(n, wide), nil
	case !wide:
		// SheetJS read on without end.
		return "", tooLarge("memory")
	}
	return "", nil
}

func (x *xlsReader) unicodeString(r *record) (string, error) {
	n, ok := r.u16()
	if ok && n == 0 {
		r.at++
		return "", nil
	}
	return x.characters(r, n, ok)
}

func (x *xlsReader) beginSubstream(id, start int, r *record) error {
	version, ok := r.u16()
	if !ok {
		version = -1
	}
	var kind int
	if len(r.b) >= 4 {
		kind = le16(r.b, 2)
	}
	known := slices.Contains([]int{0x0600, 0x0500, 0x0400, 0x0300, 0x0200, 0x0002, 0x0007}, version)
	if !known && len(r.b)-2 > 6 {
		return unreadable()
	}
	if x.biff == 8 {
		x.biff = map[int]int{0x0009: 2, 0x0209: 3, 0x0409: 4}[id]
		if x.biff == 0 {
			x.biff = map[int]int{0x0200: 2, 0x0300: 3, 0x0400: 4, 0x0500: 5, 0x0600: 8, 2: 2, 7: 2}[version]
		}
		if x.biff == 0 {
			x.biff = 8
		}
	}
	x.biffGuess = version == 0
	worksheetOnly := version == 0 && kind == 0x1000
	if worksheetOnly {
		x.biff = 5
	}
	if x.biff == 8 && version == 0 && kind == 16 {
		x.biff = 2
	}
	if x.depth++; x.depth > 1 {
		return nil
	}
	if x.biff < 5 {
		return unreadable()
	}
	x.out = &grid{}
	if worksheetOnly {
		// A lone worksheet has no list of sheets: it is one.
		if x.current == "" {
			x.current = "Sheet1"
		}
		x.hasRange, x.rows, x.cols = true, 0, 0
		x.directory[start+4] = boundSheet{name: x.current}
	} else {
		x.current = x.directory[start].name
	}
	x.chart = kind == biffChartType
	x.sheetHidden = x.directory[start].hidden
	return nil
}

func (x *xlsReader) endSubstream() {
	if x.depth--; x.depth != 0 {
		return
	}
	if x.hasRange {
		x.hidden = append(x.hidden, x.sheetHidden)
	}
	if x.current == "" {
		x.preamble, x.preambleRef = x.out, x.hasRange && x.rows > 0 && x.cols > 0
	} else {
		x.sheets[x.current] = x.out
	}
	x.out = &grid{}
}

// read takes in one record; start is where it begins in the stream.
func (x *xlsReader) read(id, start int, r *record) error {
	switch id {
	case 0x0009, 0x0209, 0x0409, 0x0809:
		return x.beginSubstream(id, start, r)
	case 0x0022:
		switch len(r.b) {
		case 1, 2, 4:
			x.date1904 = int32At(r.b, 0) == 1
		default:
			x.date1904 = false
		}
	case 0x002f:
		return refuse(contract.CostImportErrorCodeEncrypted)
	case 0x0043, 0x0243, 0x0443, 0x00e0:
		r.at = 2
		format, _ := r.u16()
		x.xfs = append(x.xfs, format)
	case 0x0085:
		position := r.u32()
		flags, _ := r.u8()
		r.at++
		n, _ := r.u8()
		wide := false
		if x.biff == 8 {
			flag, _ := r.u8()
			wide = flag != 0
		}
		sheet := boundSheet{name: r.chars(n, wide), hidden: flags&3 != 0}
		if sheet.name == "" {
			sheet.name = "Sheet1"
		}
		x.directory[position] = sheet
	case 0x0000, 0x0200:
		if x.depth != 1 {
			break
		}
		var rows, cols int
		if x.biff == 8 {
			r.u32()
			rows = r.u32()
		} else {
			r.u16()
			rows, _ = r.u16()
		}
		r.u16()
		cols, _ = r.u16()
		x.hasRange, x.rows, x.cols = true, rows, cols
	case 0x00fc:
		return x.readStrings(r)
	case 0x041e:
		format, known := r.u16()
		var code string
		var err error
		if x.biff > 5 {
			code, err = x.unicodeString(r)
		} else if n, ok := r.u8(); !ok {
			err = tooLarge("memory")
		} else {
			code = r.chars(n, false)
		}
		if err != nil {
			return err
		}
		if known {
			if bad, ok := badFormats[code]; ok {
				code = bad
			}
			x.formats[format] = code
		}
	case 0x0203:
		if x.biffGuess && x.biff == 2 {
			x.biff = 5
		}
		if len(r.b) < 14 {
			return unreadable()
		}
		at := r.cell(6)
		// A chart's series repeat their places: SheetJS put a second one next to the first.
		if x.chart && at.placed && x.out.holds(at.row, at.col) {
			at.col++
		}
		x.add(at, x.number(at.xf, math.Float64frombits(uint64(le32(r.b, 6))|uint64(le32(r.b, 10))<<32)))
	case 0x0205:
		at := r.cell(6)
		value, _ := r.u8()
		kind, typed := r.u8()
		cell := Cell{Kind: Bool}
		if typed && kind == 1 {
			cell.Kind = Failed
		} else if value == 1 {
			cell.Num = 1
		}
		x.add(at, cell)
	case 0x027e:
		at := r.cell(6)
		x.add(at, x.number(at.xf, r.rk()))
	case 0x00bd:
		end := len(r.b) - 2
		row, hasRow := r.u16()
		first, hasFirst := r.u16()
		var cells []Cell
		var formats []int
		for r.at < end {
			format, ok := r.u16()
			if !ok {
				format = -1
			}
			formats = append(formats, format)
			cells = append(cells, x.number(format, r.rk()))
		}
		if r.at != end {
			return unreadable()
		}
		last, ok := r.u16()
		if !ok || !hasFirst || len(cells) != last-first+1 {
			return unreadable()
		}
		for i, cell := range cells {
			x.add(xlsCell{row: row, col: first + i, xf: formats[i], placed: hasRow}, cell)
		}
	case 0x0006, 0x0206, 0x0406:
		at := r.cell(6)
		if r.at+8 > len(r.b) {
			return unreadable()
		}
		value := r.b[r.at : r.at+8]
		var cell Cell
		switch {
		case le16(value, 6) != 0xffff:
			cell = x.number(at.xf, math.Float64frombits(uint64(le32(value, 0))|uint64(le32(value, 4))<<32))
		case value[0] == 0:
			// The text follows in a String record.
			x.lastFormula = &at
			return nil
		case value[0] == 1:
			cell = Cell{Kind: Bool}
			if value[2] == 1 {
				cell.Num = 1
			}
		case value[0] == 2:
			cell = Cell{Kind: Failed}
		}
		x.add(at, cell)
		x.lastFormula = &at
	case 0x0207:
		text, err := x.unicodeString(r)
		if err != nil {
			return err
		}
		if x.lastFormula == nil {
			return unreadable()
		}
		x.add(*x.lastFormula, textCell(text))
		x.lastFormula = nil
	case 0x00fd:
		at := r.cell(len(r.b))
		index := r.u32()
		if index >= len(x.strings) {
			return unreadable()
		}
		x.add(at, x.strings[index])
	case 0x0204:
		if x.biffGuess && x.biff == 2 {
			x.biff = 5
		}
		at := r.cell(len(r.b))
		text, err := x.unicodeString(r)
		if err != nil {
			return err
		}
		x.add(at, textCell(text))
	case 0x00d6:
		at := r.cell(6)
		n, ok := r.u16()
		text, err := x.characters(r, n, ok)
		if err != nil {
			return err
		}
		x.add(at, textCell(text))
	}
	return nil
}

// readStrings reads the shared string table.
func (x *xlsReader) readStrings(r *record) error {
	r.u32()
	unique := r.u32()
	x.strings = nil
	for i := 0; i != unique && r.at < len(r.b); i++ {
		n, known := r.u16()
		flags, _ := r.u8()
		runs, hasRuns := 0, true
		if flags&8 != 0 {
			runs, hasRuns = r.u16()
		}
		extra := 0
		if flags&4 != 0 {
			extra = r.u32()
		}
		var text string
		switch {
		case known:
			text = r.chars(n, flags&1 != 0)
		case flags&1 == 0:
			return tooLarge("memory")
		}
		x.strings = append(x.strings, textCell(text))
		if !known || !hasRuns {
			break
		}
		r.at += 4*runs + extra
	}
	return nil
}

func (x *xlsReader) book() *book {
	out := &book{hidden: x.hidden, date1904: x.date1904}
	for _, at := range slices.Sorted(maps.Keys(x.directory)) {
		name := x.directory[at].name
		out.names = append(out.names, name)
		out.grids = append(out.grids, x.sheets[name])
	}
	if len(out.names) == 0 && x.preambleRef {
		out.names, out.grids = []string{"Sheet1"}, []*grid{x.preamble}
	}
	return out
}

// readBiff reads the workbook stream.
func readBiff(data []byte) (*book, error) {
	x := &xlsReader{
		biff: 8, out: &grid{}, directory: map[int]boundSheet{}, sheets: map[string]*grid{},
		formats: maps.Clone(builtinFormats), kinds: map[string]Kind{},
	}
	last := 0
	for at := 0; at < len(data)-1; {
		start := at
		id := le16(data, at)
		at += 2
		if id == 0 && last == recordEOF {
			break
		}
		length := 0
		if at != len(data) {
			if at+2 > len(data) {
				break
			}
			length = le16(data, at)
			at += 2
		}
		if x.depth == 0 && !isBOF(id) {
			break
		}
		if _, parsed := slices.BinarySearch(parsedRecords, id); !parsed {
			at += length
			continue
		}
		last = id
		// A future record repeats its id, one of them swapped.
		switch id {
		case 0x01c1, 0x087c, 0x087d, 0x088c, 0x0894, 0x0896, 0x089a:
			if at+2 > len(data) {
				return nil, unreadable()
			}
			if again := le16(data, at); again != id && (again&0xff<<8|again>>8) != id {
				return nil, unreadable()
			}
			at, length = at+2, length-2
			if id != 0x01c1 {
				at, length = at+10, length-10
			}
			if length < 0 {
				return nil, unreadable()
			}
		}
		if id == recordEOF {
			at += length
			x.endSubstream()
			continue
		}
		r, err := slurp(data, &at, length)
		if err != nil {
			return nil, err
		}
		if err := x.read(id, start, r); err != nil {
			return nil, err
		}
	}
	return x.book(), nil
}
