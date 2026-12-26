// Package pdf counts the pages of a PDF and copies some of them into a PDF of their own. It renders nothing.
//
// The file is read from front to back, object by object, so a damaged cross-reference table does not matter. Beyond a
// few cheap bounds it has none of its own: it is only run in a process of its own (see internal/process).
package pdf

import (
	"bytes"
	"compress/zlib"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strconv"
	"strings"
)

// Error says why a PDF cannot be opened, as a token that is safe to log: never text of the file.
type Error struct{ Kind string }

func (e *Error) Error() string { return "the PDF cannot be opened: " + e.Kind }

// ErrTooMuchData is a file whose compressed objects inflate beyond any manual.
var ErrTooMuchData = &Error{"TooMuchData"}

const (
	maxInflated = 256 << 20
	maxNesting  = 200
)

// maxPageTreeNodes bounds the page tree (nodes and pages together); a longer one is no manual.
var maxPageTreeNodes = 100_000

// The values of a PDF. A number, string, boolean or null is kept as it was written.
type (
	name  string
	ref   int
	raw   string
	dict  map[name]any
	array []any
)

type stream struct {
	dict dict
	data []byte
}

type page struct {
	num ref
	// dict is the page with what it inherits from the tree.
	dict dict
}

// Document is an opened PDF.
type Document struct {
	objects map[ref]any
	pages   []page
	// tree are the page objects and tree nodes, which a copy must not drag along.
	tree map[ref]bool

	root      any
	encrypted bool
	inflated  int
}

// PageCount is the number of pages, at least one.
func (d *Document) PageCount() int { return len(d.pages) }

var inheritable = []name{"Resources", "MediaBox", "CropBox", "Rotate"}

// Open reads a PDF. Encrypted files are refused.
func Open(data []byte) (*Document, error) {
	d := &Document{objects: map[ref]any{}, tree: map[ref]bool{}}
	if err := d.scan(data); err != nil {
		return nil, err
	}
	if d.encrypted {
		return nil, &Error{"Encrypted"}
	}
	catalog := d.dictOf(d.root)
	if catalog == nil {
		for _, num := range slices.Sorted(maps.Keys(d.objects)) {
			if c, ok := d.objects[num].(dict); ok && c["Type"] == name("Catalog") {
				catalog = c
			}
		}
	}
	if catalog == nil {
		return nil, &Error{"NoCatalog"}
	}
	root := d.dictOf(catalog["Pages"])
	if root == nil || root["Type"] != name("Pages") {
		return nil, &Error{"NoPageTree"}
	}
	if r, ok := catalog["Pages"].(ref); ok {
		d.tree[r] = true
	}
	nodes := 1
	if err := d.walk(root, dict{}, &nodes); err != nil {
		return nil, err
	}
	if len(d.pages) == 0 {
		return nil, &Error{"NoPages"}
	}
	return d, nil
}

// walk visits each node of the page tree once: a node reached a second time is a repeated child or a cycle.
func (d *Document) walk(node, inherited dict, nodes *int) error {
	inherited = maps.Clone(inherited)
	for _, key := range inheritable {
		if v, ok := node[key]; ok {
			inherited[key] = v
		}
	}
	kids, ok := d.resolve(node["Kids"]).(array)
	if !ok {
		return &Error{"BadPageNode"}
	}
	for _, entry := range kids {
		num, indirect := entry.(ref)
		if indirect {
			if d.tree[num] {
				return &Error{"RepeatedPageTreeNode"}
			}
			d.tree[num] = true
		}
		if *nodes++; *nodes > maxPageTreeNodes {
			return &Error{"PageTreeTooLarge"}
		}
		kid := d.dictOf(entry)
		switch {
		case kid == nil:
			return &Error{"BadPageNode"}
		case kid["Type"] == name("Pages"):
			if err := d.walk(kid, inherited, nodes); err != nil {
				return err
			}
		case kid["Type"] == name("Page"):
			own := maps.Clone(inherited)
			maps.Copy(own, kid)
			d.pages = append(d.pages, page{num, own})
		}
	}
	return nil
}

func (d *Document) resolve(v any) any {
	for range maxNesting {
		r, ok := v.(ref)
		if !ok {
			return v
		}
		v = d.objects[r]
	}
	return nil
}

func (d *Document) dictOf(v any) dict {
	switch v := d.resolve(v).(type) {
	case dict:
		return v
	case *stream:
		return v.dict
	}
	return nil
}

func (d *Document) trailer(t dict) {
	if root, ok := t["Root"]; ok {
		d.root = root
	}
	if _, ok := t["Encrypt"]; ok {
		d.encrypted = true
	}
}

// scan reads every object; a later definition of a number replaces an earlier one, as an incremental update means it.
func (d *Document) scan(data []byte) error {
	p := &parser{data: data}
	for p.skip(); p.pos < len(p.data); p.skip() {
		w := p.word()
		if w == "" {
			p.pos++
			continue
		}
		if w == "trailer" {
			if t, err := p.value(0); err == nil {
				if t, ok := t.(dict); ok {
					d.trailer(t)
				}
			}
			continue
		}
		num, ok := integer(w)
		if !ok {
			continue
		}
		back := p.pos
		p.skip()
		_, isGeneration := integer(p.word())
		p.skip()
		if !isGeneration || p.word() != "obj" {
			p.pos = back
			continue
		}
		body := p.pos
		v, err := p.value(0)
		if err != nil {
			p.pos = body
			continue
		}
		if t, ok := v.(dict); ok {
			p.skip()
			if bytes.HasPrefix(p.data[p.pos:], []byte("stream")) {
				content, err := p.stream(t)
				if err != nil {
					p.pos = body
					continue
				}
				s := &stream{t, content}
				switch t["Type"] {
				case name("XRef"):
					d.trailer(t)
				case name("ObjStm"):
					if err := d.unpack(s); err != nil {
						return err
					}
				}
				v = s
			}
		}
		d.objects[ref(num)] = v
	}
	return nil
}

// unpack reads the objects of an object stream. One that cannot be decoded is left out: its objects are then missing.
func (d *Document) unpack(s *stream) error {
	data, err := d.inflate(s)
	if errors.Is(err, ErrTooMuchData) {
		return err
	}
	count, ok1 := number(s.dict["N"])
	first, ok2 := number(s.dict["First"])
	if err != nil || !ok1 || !ok2 || first < 0 || first > len(data) {
		return nil
	}
	header := &parser{data: data[:first]}
	for range count {
		header.skip()
		num, ok1 := integer(header.word())
		header.skip()
		at, ok2 := integer(header.word())
		if !ok1 || !ok2 {
			break
		}
		if at < 0 || at >= len(data)-first {
			continue
		}
		body := &parser{data: data, pos: first + at}
		if v, err := body.value(0); err == nil {
			d.objects[ref(num)] = v
		}
	}
	return nil
}

// inflate decodes an object stream: not compressed or deflated, with or without a PNG predictor.
func (d *Document) inflate(s *stream) ([]byte, error) {
	filter, params := s.dict["Filter"], s.dict["DecodeParms"]
	if a, ok := filter.(array); ok && len(a) <= 1 {
		filter = nil
		if len(a) == 1 {
			filter = a[0]
		}
		if p, ok := params.(array); ok && len(p) == 1 {
			params = p[0]
		}
	}
	data := s.data
	switch filter {
	case nil:
	case name("FlateDecode"):
		r, err := zlib.NewReader(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		var out bytes.Buffer
		// A truncated stream still holds the objects before the cut.
		_, err = io.Copy(&out, io.LimitReader(r, int64(maxInflated-d.inflated)+1))
		if err != nil && out.Len() == 0 {
			return nil, err
		}
		data = out.Bytes()
	default:
		return nil, errors.New("unsupported filter")
	}
	if d.inflated += len(data); d.inflated > maxInflated {
		return nil, ErrTooMuchData
	}
	p, _ := d.resolve(params).(dict)
	if predictor, ok := number(p["Predictor"]); ok && predictor > 1 {
		if predictor < 10 {
			return nil, errors.New("unsupported predictor")
		}
		return unpredict(data, p)
	}
	return data, nil
}

func unpredict(data []byte, params dict) ([]byte, error) {
	value := func(key name, fallback int) int {
		if n, ok := number(params[key]); ok {
			return n
		}
		return fallback
	}
	colors, bits, columns := value("Colors", 1), value("BitsPerComponent", 8), value("Columns", 1)
	if colors < 1 || colors > 32 || bits < 1 || bits > 16 || columns < 1 || columns > 1<<20 {
		return nil, errors.New("bad predictor parameters")
	}
	pixel, width := max(1, colors*bits/8), (colors*bits*columns+7)/8
	out := make([]byte, 0, len(data))
	previous := make([]byte, width)
	for len(data) > width {
		kind, row := data[0], slices.Clone(data[1:width+1])
		for i := range row {
			var left, upLeft byte
			if i >= pixel {
				left, upLeft = row[i-pixel], previous[i-pixel]
			}
			up := previous[i]
			switch kind {
			case 1:
				row[i] += left
			case 2:
				row[i] += up
			case 3:
				row[i] += byte((int(left) + int(up)) / 2)
			case 4:
				row[i] += paeth(left, up, upLeft)
			}
		}
		out = append(out, row...)
		previous, data = row, data[width+1:]
	}
	return out, nil
}

func paeth(a, b, c byte) byte {
	p := int(a) + int(b) - int(c)
	pa, pb, pc := abs(p-int(a)), abs(p-int(b)), abs(p-int(c))
	switch {
	case pa <= pb && pa <= pc:
		return a
	case pb <= pc:
		return b
	}
	return c
}

func abs(n int) int { return max(n, -n) }

func integer(w string) (int, bool) {
	n, err := strconv.Atoi(w)
	return n, err == nil && n >= 0
}

func number(v any) (int, bool) {
	r, ok := v.(raw)
	if !ok {
		return 0, false
	}
	return integer(string(r))
}

type parser struct {
	data []byte
	pos  int
}

var errSyntax = errors.New("syntax")

func space(c byte) bool {
	return c == 0 || c == '\t' || c == '\n' || c == '\f' || c == '\r' || c == ' '
}

func delimiter(c byte) bool { return strings.IndexByte("()<>[]{}/%", c) >= 0 }

// skip passes white space and comments.
func (p *parser) skip() {
	for p.pos < len(p.data) {
		switch c := p.data[p.pos]; {
		case space(c):
			p.pos++
		case c == '%':
			for p.pos < len(p.data) && p.data[p.pos] != '\n' && p.data[p.pos] != '\r' {
				p.pos++
			}
		default:
			return
		}
	}
}

// word is the run of regular characters here.
func (p *parser) word() string {
	start := p.pos
	for p.pos < len(p.data) && !space(p.data[p.pos]) && !delimiter(p.data[p.pos]) {
		p.pos++
	}
	return string(p.data[start:p.pos])
}

func (p *parser) value(depth int) (any, error) {
	p.skip()
	if p.pos >= len(p.data) || depth > maxNesting {
		return nil, errSyntax
	}
	start := p.pos
	switch p.data[p.pos] {
	case '/':
		p.pos++
		return decodeName(p.word()), nil
	case '(':
		for open := 0; p.pos < len(p.data); p.pos++ {
			switch p.data[p.pos] {
			case '\\':
				p.pos++
			case '(':
				open++
			case ')':
				if open--; open == 0 {
					p.pos++
					return raw(p.data[start:p.pos]), nil
				}
			}
		}
		return nil, errSyntax
	case '[':
		p.pos++
		out := array{}
		for {
			p.skip()
			if p.pos < len(p.data) && p.data[p.pos] == ']' {
				p.pos++
				return out, nil
			}
			v, err := p.value(depth + 1)
			if err != nil {
				return nil, err
			}
			out = append(out, v)
		}
	case '<':
		if p.pos+1 >= len(p.data) || p.data[p.pos+1] != '<' {
			end := bytes.IndexByte(p.data[p.pos:], '>')
			if end < 0 {
				return nil, errSyntax
			}
			p.pos += end + 1
			return raw(p.data[start:p.pos]), nil
		}
		p.pos += 2
		out := dict{}
		for {
			p.skip()
			if bytes.HasPrefix(p.data[p.pos:], []byte(">>")) {
				p.pos += 2
				return out, nil
			}
			if p.pos >= len(p.data) || p.data[p.pos] != '/' {
				return nil, errSyntax
			}
			p.pos++
			key := decodeName(p.word())
			v, err := p.value(depth + 1)
			if err != nil {
				return nil, err
			}
			out[key] = v
		}
	}
	w := p.word()
	if w == "true" || w == "false" || w == "null" {
		return raw(w), nil
	}
	if _, err := strconv.ParseFloat(w, 64); err != nil {
		return nil, errSyntax
	}
	// `12 0 R` is a reference.
	if num, ok := integer(w); ok {
		back := p.pos
		p.skip()
		if _, ok := integer(p.word()); ok {
			p.skip()
			if p.word() == "R" {
				return ref(num), nil
			}
		}
		p.pos = back
	}
	return raw(w), nil
}

// stream reads the content that follows the dictionary t.
func (p *parser) stream(t dict) ([]byte, error) {
	p.pos += len("stream")
	if p.pos < len(p.data) && p.data[p.pos] == '\r' {
		p.pos++
	}
	if p.pos < len(p.data) && p.data[p.pos] == '\n' {
		p.pos++
	}
	start := p.pos
	if n, ok := number(t["Length"]); ok && n <= len(p.data)-start {
		p.pos = start + n
		p.skip()
		if bytes.HasPrefix(p.data[p.pos:], []byte("endstream")) {
			p.pos += len("endstream")
			return p.data[start : start+n], nil
		}
	}
	// The length is indirect or wrong: the content ends before the keyword.
	n := bytes.Index(p.data[start:], []byte("endstream"))
	if n < 0 {
		return nil, errSyntax
	}
	content := p.data[start : start+n]
	p.pos = start + n + len("endstream")
	content, _ = bytes.CutSuffix(content, []byte("\n"))
	content, _ = bytes.CutSuffix(content, []byte("\r"))
	return content, nil
}

func decodeName(s string) name {
	if !strings.ContainsRune(s, '#') {
		return name(s)
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '#' && i+2 < len(s) {
			if c, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
				b.WriteByte(byte(c))
				i += 2
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return name(b.String())
}

// Extract is a PDF of the pages first to last (from 1, both included, within the pages of this one).
func (d *Document) Extract(first, last int) ([]byte, error) {
	if first < 1 || last < first || last > len(d.pages) {
		return nil, &Error{"NoSuchPage"}
	}
	selected := d.pages[first-1 : last]
	// 1 is the catalog, 2 the page tree, then the pages, then what they refer to.
	objects := []any{dict{"Type": name("Catalog"), "Pages": ref(2)}, nil}
	numbers := map[ref]ref{}
	var queue []ref
	for i, pg := range selected {
		if pg.num != 0 {
			numbers[pg.num] = ref(3 + i)
		}
	}
	next := ref(3 + len(selected))

	var copied func(v any) any
	copied = func(v any) any {
		switch v := v.(type) {
		case dict:
			out := make(dict, len(v))
			for _, key := range slices.Sorted(maps.Keys(v)) {
				out[key] = copied(v[key])
			}
			return out
		case array:
			out := make(array, len(v))
			for i, item := range v {
				out[i] = copied(item)
			}
			return out
		case ref:
			if n, ok := numbers[v]; ok {
				return n
			}
			// Another page, or the tree it hangs in, does not come along.
			if _, ok := d.objects[v]; !ok || d.tree[v] {
				return raw("null")
			}
			numbers[v] = next
			next++
			queue = append(queue, v)
			return numbers[v]
		}
		return v
	}

	kids := array{}
	for i, pg := range selected {
		own := maps.Clone(pg.dict)
		delete(own, "Parent")
		out := copied(own).(dict)
		out["Parent"] = ref(2)
		objects = append(objects, out)
		kids = append(kids, ref(3+i))
	}
	objects[1] = dict{"Type": name("Pages"), "Kids": kids, "Count": raw(strconv.Itoa(len(kids)))}
	for i := 0; i < len(queue); i++ {
		s, ok := d.objects[queue[i]].(*stream)
		if !ok {
			objects = append(objects, copied(d.objects[queue[i]]))
			continue
		}
		t := maps.Clone(s.dict)
		delete(t, "Length")
		t = copied(t).(dict)
		t["Length"] = raw(strconv.Itoa(len(s.data)))
		objects = append(objects, &stream{t, s.data})
	}

	var out bytes.Buffer
	out.WriteString("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
	offsets := make([]int, len(objects))
	for i, v := range objects {
		offsets[i] = out.Len()
		fmt.Fprintf(&out, "%d 0 obj\n", i+1)
		write(&out, v)
		out.WriteString("\nendobj\n")
	}
	xref := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, at := range offsets {
		fmt.Fprintf(&out, "%010d 00000 n \n", at)
	}
	fmt.Fprintf(&out, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, xref)
	return out.Bytes(), nil
}

func writeName(out *bytes.Buffer, n name) {
	out.WriteByte('/')
	for _, c := range []byte(n) {
		if c < 0x21 || c > 0x7e || c == '#' || delimiter(c) {
			fmt.Fprintf(out, "#%02X", c)
		} else {
			out.WriteByte(c)
		}
	}
}

func write(out *bytes.Buffer, v any) {
	switch v := v.(type) {
	case name:
		writeName(out, v)
	case ref:
		fmt.Fprintf(out, "%d 0 R", v)
	case raw:
		out.WriteString(string(v))
	case array:
		out.WriteByte('[')
		for i, item := range v {
			if i > 0 {
				out.WriteByte(' ')
			}
			write(out, item)
		}
		out.WriteByte(']')
	case dict:
		out.WriteString("<<")
		for _, key := range slices.Sorted(maps.Keys(v)) {
			out.WriteByte('\n')
			writeName(out, key)
			out.WriteByte(' ')
			write(out, v[key])
		}
		out.WriteString("\n>>")
	case *stream:
		write(out, v.dict)
		out.WriteString("\nstream\n")
		out.Write(v.data)
		out.WriteString("\nendstream")
	default:
		out.WriteString("null")
	}
}
