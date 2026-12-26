package markdown

import (
	"io"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/net/html"
)

// The HTML of a rendering goes through the same rules as sanitize-html 2.x applies in the TypeScript server: which
// elements and attributes stay, how text is escaped and how htmlparser2 nests what it reads.

type attribute struct {
	name, value string
}

type attributes []attribute

func (a attributes) get(name string) (string, bool) {
	for _, attr := range a {
		if attr.name == name {
			return attr.value, true
		}
	}
	return "", false
}

type policy struct {
	// Elements that stay. Others lose their tags and keep their content.
	tags []string
	// Elements that lose their content too when they are not allowed.
	nonText []string
	// Rewrites the attributes of an element; false removes it.
	transform func(tag string, attrs attributes) (attributes, bool)
}

var defaultNonText = []string{"script", "style", "textarea", "option", "xmp"}

// The attributes an element may keep. An element without an entry writes none.
var allowedAttributes = map[string][]string{
	"h1": {"id"}, "h2": {"id"}, "h3": {"id"}, "h4": {"id"}, "h5": {"id"}, "h6": {"id"},
	"a":       {"href", "title", "rel", "target"},
	"img":     {"src", "alt", "title", "loading", "decoding", "referrerpolicy"},
	"input":   {"type", "disabled", "checked"},
	"details": {"open"},
	"th":      {"align"},
	"td":      {"align"},
	"ol":      {"start"},
	"code":    {"class"},
}

var (
	selfClosing = []string{"img", "br", "hr", "area", "base", "basefont", "input", "link", "meta", "col"}
	// Attributes whose empty value says nothing, of those allowed above.
	nonBoolean = []string{"abbr", "alt", "class", "decoding", "href", "id", "loading", "referrerpolicy", "rel", "src",
		"start", "target", "title", "type"}
	voidElements = []string{"area", "base", "basefont", "br", "col", "command", "embed", "frame", "hr", "img", "input",
		"isindex", "keygen", "link", "meta", "param", "source", "track", "wbr"}
)

// What opening an element closes, as htmlparser2 has it.
var impliesClose = func() map[string][]string {
	form := []string{"input", "option", "optgroup", "select", "button", "datalist", "textarea"}
	headings := []string{"h1", "h2", "h3", "h4", "h5", "h6", "p"}
	out := map[string][]string{
		"tr": {"tr", "th", "td"}, "th": {"th"}, "td": {"thead", "th", "td"}, "body": {"head", "link", "script"},
		"a": {"a"}, "li": {"li"}, "p": {"p"}, "option": {"option"}, "optgroup": {"optgroup", "option"},
		"dd": {"dd", "dt"}, "dt": {"dd", "dt"}, "rt": {"rt", "rp"}, "rp": {"rt", "rp"},
		"tbody": {"thead", "tbody"}, "tfoot": {"thead", "tbody"},
	}
	for _, name := range []string{"h1", "h2", "h3", "h4", "h5", "h6"} {
		out[name] = headings
	}
	for _, name := range []string{"select", "input", "output", "button", "datalist", "textarea"} {
		out[name] = form
	}
	for _, name := range []string{"address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset",
		"figcaption", "figure", "footer", "form", "header", "hr", "main", "nav", "ol", "pre", "section", "table", "ul"} {
		out[name] = []string{"p"}
	}
	return out
}()

var (
	textEscaper  = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
	quoteEscaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;")
)

const (
	maxParserDepth    = 1000
	maxIframeFallback = 8
)

type frame struct {
	tag         string
	attrs       attributes
	start, size int // of the written opening tag
	skip        bool
}

type sanitizer struct {
	policy policy
	input  string
	out    []byte
	frames []frame
	// The elements the parser has open, innermost last, and how many of them are svg or math.
	open    []string
	foreign int
	forms   int
	// Content that is being discarded.
	skipText  bool
	skipDepth int
	// A browser reads <noscript> as raw text up to its end tag, wherever this parser closes it.
	rawEnd        int // -1 when there is no such region
	skipRaw       bool
	depth         int
	stopped       bool
	cuts          [][2]int // opening tags of the output that go, in order of their closing
	position      int      // byte offset of the current token
	next          int
	iframeNesting int
}

func sanitize(input string, p policy) string {
	return sanitizeNested(input, p, 0)
}

func sanitizeNested(input string, p policy, iframes int) string {
	// Outside svg and math a browser ends `<![CDATA[` at the first `>`, the parser would read to `]]>`.
	input = strings.ReplaceAll(input, "<![CDATA[", "<!&#91;CDATA[")
	s := &sanitizer{policy: p, input: input, rawEnd: -1, iframeNesting: iframes, out: make([]byte, 0, len(input))}
	s.parse()
	return s.result()
}

func (s *sanitizer) result() string {
	if len(s.cuts) == 0 {
		return string(s.out)
	}
	slices.SortFunc(s.cuts, func(a, b [2]int) int { return a[0] - b[0] })
	var out strings.Builder
	at := 0
	for _, cut := range s.cuts {
		out.Write(s.out[at:cut[0]])
		at = cut[1]
	}
	out.Write(s.out[at:])
	return out.String()
}

func (s *sanitizer) parse() {
	z := html.NewTokenizer(strings.NewReader(s.input))
	for !s.stopped {
		kind := z.Next()
		s.position = s.next
		s.next += len(z.Raw())
		switch kind {
		case html.ErrorToken:
			if err := z.Err(); err != io.EOF {
				// Nothing but the end of the input ends the tokens of a string.
				panic(err)
			}
			s.position = len(s.input)
			for len(s.open) > 0 {
				s.pop()
			}
			return
		case html.TextToken:
			s.text(string(z.Text()))
		case html.StartTagToken, html.SelfClosingTagToken:
			name, more := z.TagName()
			tag := string(name)
			var attrs attributes
			for more {
				var key, value []byte
				key, value, more = z.TagAttr()
				attrs = append(attrs, attribute{string(key), string(value)})
			}
			if tag == "image" && s.foreign == 0 {
				tag = "img"
			}
			// Raw text is read as such only where the parser of the TypeScript does.
			if tag == "noscript" || s.foreign > 0 || kind == html.SelfClosingTagToken || tag == "svg" || tag == "math" {
				z.NextIsNotRawText()
			}
			closeNow := kind == html.SelfClosingTagToken && (s.foreign > 0 || tag == "svg" || tag == "math")
			s.startTag(tag, attrs)
			if closeNow && len(s.open) > 0 && s.open[len(s.open)-1] == tag {
				s.pop()
			}
		case html.EndTagToken:
			name, _ := z.TagName()
			s.endTag(string(name))
		}
	}
	// The rest of the input is dropped and the elements written so far are closed.
	s.stopped = false
	s.position = len(s.input)
	for len(s.frames) > 0 {
		s.onClose(s.frames[len(s.frames)-1].tag)
	}
}

func (s *sanitizer) startTag(tag string, attrs attributes) {
	if tag == "form" && s.forms > 0 {
		return
	}
	for closes := impliesClose[tag]; len(s.open) > 0 && slices.Contains(closes, s.open[len(s.open)-1]); {
		s.pop()
	}
	if slices.Contains(voidElements, tag) {
		s.onOpen(tag, attrs)
		s.onClose(tag)
		return
	}
	s.open = append(s.open, tag)
	switch tag {
	case "svg", "math":
		s.foreign++
	case "form":
		s.forms++
	}
	s.onOpen(tag, attrs)
}

func (s *sanitizer) endTag(tag string) {
	if tag == "image" && s.foreign == 0 {
		tag = "img"
	}
	if slices.Contains(voidElements, tag) {
		if tag == "br" {
			s.onOpen(tag, nil)
			s.onClose(tag)
		}
		return
	}
	for i := len(s.open) - 1; i >= 0; i-- {
		if s.open[i] == tag {
			for len(s.open) > i {
				s.pop()
			}
			return
		}
	}
	if tag == "p" {
		s.startTag(tag, nil)
		s.pop()
	}
}

func (s *sanitizer) pop() {
	tag := s.open[len(s.open)-1]
	s.open = s.open[:len(s.open)-1]
	switch tag {
	case "svg", "math":
		s.foreign--
	case "form":
		s.forms--
	}
	s.onClose(tag)
}

func (s *sanitizer) leaveRawRegion() {
	if s.rawEnd >= 0 && s.position >= s.rawEnd {
		s.rawEnd, s.skipRaw = -1, false
	}
}

var noscriptEnd = regexp.MustCompile(`(?i)</noscript[\t\n\f\r />]`)

func (s *sanitizer) findRawEnd() int {
	if at := noscriptEnd.FindStringIndex(s.input[s.next:]); at != nil {
		return s.next + at[0]
	}
	return len(s.input) + 1
}

func (s *sanitizer) onOpen(tag string, attrs attributes) {
	if s.stopped {
		return
	}
	if s.depth++; s.depth > maxParserDepth {
		s.stopped = true
		return
	}
	s.leaveRawRegion()
	if s.skipRaw {
		return
	}
	if s.skipText {
		s.skipDepth++
		if s.rawEnd < 0 && tag == "noscript" {
			s.rawEnd = s.findRawEnd()
		}
		return
	}
	keep := true
	if s.policy.transform != nil {
		attrs, keep = s.policy.transform(tag, attrs)
	}
	s.frames = append(s.frames, frame{tag: tag, attrs: attrs, start: len(s.out)})
	f := &s.frames[len(s.frames)-1]
	if !slices.Contains(s.policy.tags, tag) {
		f.skip = true
		if slices.Contains(s.policy.nonText, tag) {
			s.skipText, s.skipDepth = true, 1
			if tag == "noscript" {
				s.rawEnd = s.findRawEnd()
			}
		}
		return
	}
	s.out = append(append(s.out, '<'), tag...)
	allowed, filtered := allowedAttributes[tag]
	if filtered {
		for _, a := range f.attrs {
			s.writeAttribute(tag, allowed, a)
		}
	}
	if slices.Contains(selfClosing, tag) {
		s.out = append(s.out, " />"...)
	} else {
		s.out = append(s.out, '>')
	}
	f.size = len(s.out) - f.start
	// An element whose transform refused it is removed when it closes.
	if !keep {
		f.attrs = attributes{{dropAttribute, "1"}}
	} else if filtered {
		f.attrs = nil
	}
}

const dropAttribute = "data-hw-drop"

var (
	alignments = []string{"left", "center", "right"}
	linkScheme = regexp.MustCompile(`^([a-zA-Z][a-zA-Z0-9.\-+]*):`)
	ignored    = regexp.MustCompile("[\x00-\x20]+")
)

func (s *sanitizer) writeAttribute(tag string, allowed []string, a attribute) {
	name, value := a.name, a.value
	if strings.ContainsAny(name, "\x00\t\n\f\r /<=>") || name == "" {
		return
	}
	if value == "" && name != "alt" && slices.Contains(nonBoolean, name) {
		return
	}
	if !slices.Contains(allowed, name) {
		return
	}
	switch name {
	case "align":
		if !slices.Contains(alignments, value) {
			value = ""
		}
	case "href", "src":
		if naughtyURL(tag, value) {
			return
		}
	case "class":
		classes := slices.DeleteFunc(strings.FieldsFunc(value, isSpace), func(c string) bool {
			return !strings.HasPrefix(c, "language-")
		})
		if value = strings.Join(classes, " "); value == "" {
			return
		}
	}
	s.out = append(append(s.out, ' '), name...)
	if value != "" {
		s.out = append(append(append(s.out, `="`...), quoteEscaper.Replace(value)...), '"')
	} else if name == "alt" {
		s.out = append(s.out, `=""`...)
	}
}

// naughtyURL refuses a scheme that is not allowed and protocol relative addresses, read the way a browser would.
func naughtyURL(tag, value string) bool {
	value = ignored.ReplaceAllString(value, "")
	value = withoutComments(value)
	m := linkScheme.FindStringSubmatch(value)
	if m == nil {
		return len(value) >= 2 && strings.IndexByte(`/\`, value[0]) >= 0 && strings.IndexByte(`/\`, value[1]) >= 0
	}
	schemes := linkSchemes
	if tag == "img" {
		schemes = imageSchemes
	}
	return !slices.Contains(schemes, strings.ToLower(m[1]))
}

func withoutComments(value string) string {
	if !strings.Contains(value, "<!--") {
		return value
	}
	out := make([]byte, 0, len(value))
	for i := 0; i < len(value); {
		out = append(out, value[i])
		i++
		if n := len(out); n >= 4 && string(out[n-4:]) == "<!--" {
			end := strings.Index(value[i:], "-->")
			if end < 0 {
				return string(out) + value[i:]
			}
			out = out[:n-4]
			i += end + 3
		}
	}
	return string(out)
}

func (s *sanitizer) text(text string) {
	s.leaveRawRegion()
	if s.skipText || s.skipRaw {
		return
	}
	tag := ""
	if len(s.frames) > 0 {
		tag = s.frames[len(s.frames)-1].tag
	}
	// What an iframe holds is raw text to the parser; it is read again as markup.
	if tag == "iframe" && !slices.Contains(s.policy.tags, tag) && s.iframeNesting < maxIframeFallback {
		s.out = append(s.out, sanitizeNested(text, s.policy, s.iframeNesting+1)...)
		return
	}
	s.out = append(s.out, textEscaper.Replace(text)...)
}

func (s *sanitizer) onClose(tag string) {
	if s.stopped {
		return
	}
	s.depth--
	s.leaveRawRegion()
	if s.skipRaw {
		if len(s.frames) == 0 || s.frames[len(s.frames)-1].tag != tag {
			return
		}
	} else if s.skipText {
		if s.skipDepth--; s.skipDepth > 0 {
			return
		}
		s.skipText = false
		if s.rawEnd >= 0 {
			s.skipRaw = true
		}
	}
	if len(s.frames) == 0 {
		return
	}
	f := s.frames[len(s.frames)-1]
	if f.tag != tag {
		return
	}
	s.frames = s.frames[:len(s.frames)-1]
	if f.skip {
		return
	}
	if mark, _ := f.attrs.get(dropAttribute); mark == "1" {
		if tag == "a" {
			s.cuts = append(s.cuts, [2]int{f.start, f.start + f.size})
		} else {
			s.out = s.out[:f.start]
			s.cuts = slices.DeleteFunc(s.cuts, func(cut [2]int) bool { return cut[0] >= f.start })
		}
		return
	}
	if !slices.Contains(selfClosing, tag) {
		s.out = append(append(append(s.out, "</"...), tag...), '>')
	}
}
