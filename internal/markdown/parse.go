package markdown

import (
	"bytes"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"

	"github.com/orellbuehler/hauswart/internal/js"
)

// goldmark reads the blocks and the inline marks as marked does. What marked does differently is replaced by parsers
// of our own: `[[slug]]` links, bare addresses, task boxes and strikethrough.
var markdownParser = parser.NewParser(
	parser.WithBlockParsers(parser.DefaultBlockParsers()...),
	parser.WithInlineParsers(
		util.Prioritized(parser.NewCodeSpanParser(), 100),
		util.Prioritized(wikiParser{}, 150),
		util.Prioritized(boxParser{}, 160),
		util.Prioritized(parser.NewLinkParser(), 200),
		util.Prioritized(parser.NewAutoLinkParser(), 300),
		util.Prioritized(parser.NewRawHTMLParser(), 400),
		util.Prioritized(parser.NewEmphasisParser(), 500),
		util.Prioritized(strikeParser{}, 500),
		util.Prioritized(addressParser{}, 900),
	),
	parser.WithParagraphTransformers(
		util.Prioritized(parser.LinkReferenceParagraphTransformer, 100),
		util.Prioritized(extension.NewTableParagraphTransformer(), 200),
	),
	parser.WithASTTransformers(util.Prioritized(extension.NewTableASTTransformer(), 0)),
)

type document struct {
	source []byte
	root   ast.Node
	open   bool // the text did not end with a line break
}

// marked takes no control character in a link's destination (angle brackets aside), so such a link stays text.
var controlDestination = regexp.MustCompile("\\](\\([ \t\n]*(?:[^ \t\n()<][^ \t\n()]*)?[\x00-\x08\x0b\x0c\x0e-\x1f])")

func parse(texts []string) ([]document, error) {
	out := make([]document, len(texts))
	for i, t := range texts {
		source := controlDestination.ReplaceAll([]byte(limitNesting(t)), []byte(`]\${1}`))
		open := !bytes.HasSuffix(source, []byte("\n"))
		if open {
			// goldmark misses the info of a code fence on a last line without a break.
			source = append(source, '\n')
		}
		if tooComplex(source) {
			return nil, ErrTooComplex
		}
		root := markdownParser.Parse(text.NewReader(source))
		mergeText(root)
		out[i] = document{source, root, open}
	}
	return out, nil
}

// The parser cuts running text wherever a parser of ours was asked; a character reference must not be cut.
func mergeText(parent ast.Node) {
	for n := parent.FirstChild(); n != nil; n = n.NextSibling() {
		a, ok := n.(*ast.Text)
		if !ok {
			mergeText(n)
			continue
		}
		for {
			b, ok := a.NextSibling().(*ast.Text)
			if !ok || a.SoftLineBreak() || a.HardLineBreak() || a.IsRaw() || b.IsRaw() || a.Segment.Stop != b.Segment.Start ||
				b.Segment.Padding != 0 {
				break
			}
			a.Segment = a.Segment.WithStop(b.Segment.Stop)
			a.SetSoftLineBreak(b.SoftLineBreak())
			a.SetHardLineBreak(b.HardLineBreak())
			parent.RemoveChild(parent, b)
		}
	}
}

type wikiLink struct {
	ast.BaseInline
	slug, label string
}

var kindWikiLink = ast.NewNodeKind("WikiLink")

func (*wikiLink) Kind() ast.NodeKind { return kindWikiLink }
func (n *wikiLink) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{"slug": n.slug}, nil)
}

type wikiParser struct{}

// `!` too, because `![[x]]` is a `!` and a link, not the start of an image.
func (wikiParser) Trigger() []byte { return []byte{'!', '['} }

func (wikiParser) Parse(_ ast.Node, block text.Reader, _ parser.Context) ast.Node {
	line, segment := block.PeekLine()
	if line[0] == '!' {
		if _, _, n := scanWikiLink(line[1:]); n == 0 {
			return nil
		}
		block.Advance(1)
		return ast.NewTextSegment(segment.WithStop(segment.Start + 1))
	}
	slug, label, n := scanWikiLink(line)
	if n == 0 {
		return nil
	}
	block.Advance(n)
	return &wikiLink{slug: slug, label: label}
}

// scanWikiLink reads `[[slug]]` or `[[slug|label]]` at the start of a line; n is its length, 0 if there is none.
func scanWikiLink(line []byte) (slug, label string, n int) {
	if !bytes.HasPrefix(line, []byte("[[")) {
		return "", "", 0
	}
	part := func(from int, stop string) int {
		i := from
		for count := 0; i < len(line) && !strings.ContainsRune(stop, rune(line[i])); count++ {
			if count == 200 {
				return from
			}
			_, size := utf8.DecodeRune(line[i:])
			i += size
		}
		return i
	}
	end := part(2, "[]\n|")
	if end == 2 {
		return "", "", 0
	}
	slug = js.Trim(string(line[2:end]))
	label = slug
	if end < len(line) && line[end] == '|' {
		from := end + 1
		if end = part(from, "[]\n"); end == from {
			return "", "", 0
		}
		label = js.Trim(string(line[from:end]))
	}
	if slug == "" || !bytes.HasPrefix(line[end:], []byte("]]")) {
		return "", "", 0
	}
	if label == "" {
		label = slug
	}
	return slug, label, end + 2
}

type taskBox struct {
	ast.BaseInline
	checked bool
}

var kindTaskBox = ast.NewNodeKind("TaskBox")

func (*taskBox) Kind() ast.NodeKind              { return kindTaskBox }
func (n *taskBox) Dump(source []byte, level int) { ast.DumpHelper(n, source, level, nil, nil) }

type boxParser struct{}

var taskMarker = regexp.MustCompile(`^\[([ xX])\] +`)

func (boxParser) Trigger() []byte { return []byte{'['} }

func (boxParser) Parse(parent ast.Node, block text.Reader, _ parser.Context) ast.Node {
	item := parent.Parent()
	if item == nil || item.Kind() != ast.KindListItem || item.FirstChild() != parent || parent.HasChildren() {
		return nil
	}
	line, _ := block.PeekLine()
	m := taskMarker.FindSubmatch(line)
	if m == nil || js.Trim(string(line[len(m[0]):])) == "" {
		return nil
	}
	block.Advance(len(m[0]))
	return &taskBox{checked: m[1][0] != ' '}
}

// Strikethrough closes only with as many tildes as opened it, one or two.
type strikeProcessor struct{}

func (strikeProcessor) IsDelimiter(b byte) bool { return b == '~' }

func (strikeProcessor) CanOpenCloser(opener, closer *parser.Delimiter) bool {
	return opener.Char == closer.Char && opener.OriginalLength == closer.OriginalLength
}

func (strikeProcessor) OnMatch(int) ast.Node { return extast.NewStrikethrough() }

type strikeParser struct{}

func (strikeParser) Trigger() []byte { return []byte{'~'} }

func (strikeParser) Parse(_ ast.Node, block text.Reader, pc parser.Context) ast.Node {
	before := block.PrecendingCharacter()
	line, segment := block.PeekLine()
	node := parser.ScanDelimiter(line, before, 1, strikeProcessor{})
	if node == nil || node.OriginalLength > 2 || before == '~' {
		return nil
	}
	node.Segment = segment.WithStop(segment.Start + node.OriginalLength)
	block.Advance(node.OriginalLength)
	pc.PushDelimiter(node)
	return node
}

// A bare address, www host or mail address in running text.
type addressLink struct {
	ast.BaseInline
	text, href string
}

var kindAddressLink = ast.NewNodeKind("AddressLink")

func (*addressLink) Kind() ast.NodeKind { return kindAddressLink }
func (n *addressLink) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{"href": n.href}, nil)
}

type addressParser struct{}

// Every mark an address can follow; ' ' stands for blanks and the start of a line.
var addressTriggers = []byte(" !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~")

func (addressParser) Trigger() []byte { return addressTriggers }

func (addressParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	line, segment := block.PeekLine()
	before := block.PrecendingCharacter()
	// The parser is asked at the mark or blank in front of an address, or at the start of a line. It is not asked
	// behind a backslash escape, so it looks there from the backslash.
	offsets := []int{0}
	if len(line) > 2 && line[0] == '\\' && util.IsPunct(line[1]) {
		offsets = []int{0, 2}
	} else if util.IsPunct(line[0]) || util.IsSpace(line[0]) {
		offsets = []int{0, 1}
	}
	// marked looks for an address right after a tag, a link or code, whatever the character in front of it is.
	after := false
	if last := parent.LastChild(); last != nil {
		switch last.Kind() {
		case ast.KindRawHTML, ast.KindCodeSpan, ast.KindLink, ast.KindImage, ast.KindAutoLink, kindWikiLink, kindAddressLink:
			after = true
		}
	}
	for _, at := range offsets {
		previous := before
		if at > 0 {
			previous = rune(line[at-1])
		}
		found, href := scanAddress(line[at:], previous, at == 0 && after || at == 2, pc.IsInLinkLabel())
		if found == "" {
			continue
		}
		if at > 0 {
			ast.MergeOrAppendTextSegment(parent, segment.WithStop(segment.Start+at))
		}
		block.Advance(at + len(found))
		return &addressLink{text: found, href: href}
	}
	return nil
}

var (
	address = regexp.MustCompile(`^(?:(?i:https?|ftp)://|www\.)(?:[a-zA-Z0-9\-]+\.?)+` +
		`[^\t\n\v\f\r <\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]*`)
	protocol = regexp.MustCompile(`^(?i:https?|ftp)://`)
	entityAt = regexp.MustCompile(`^&[a-zA-Z0-9]+;$`)
)

// scanAddress reads what marked links at the start of s, given the character in front of it.
func scanAddress(s []byte, before rune, boundary, inLabel bool) (found, href string) {
	letter := before < 128 && unicode.IsLetter(before)
	www := bytes.HasPrefix(s, []byte("www.")) && (boundary || unicode.IsSpace(before) ||
		strings.ContainsRune("*_~(", before) || before == '[' && closesBracket(s))
	switch {
	case !letter && protocol.Match(s), www:
		m := address.Find(s)
		if m == nil {
			return "", ""
		}
		found = string(m)
		// A `]` without its `[` that is followed by a target closes the link text we are in.
		if inLabel {
			depth := 0
			for i, c := range []byte(found) {
				if c == '[' {
					depth++
				} else if c == ']' {
					if depth--; depth < 0 && i+1 < len(found) && (found[i+1] == '(' || found[i+1] == '[') {
						found = found[:i]
						break
					}
				}
			}
		}
		// Inside emphasis the mark that closes it ends the address.
		if strings.ContainsRune("*_~", before) {
			for i := 1; i < len(found); i++ {
				if rune(found[i]) != before {
					continue
				}
				end := i + 1
				for end < len(found) && rune(found[end]) == before {
					end++
				}
				if end == len(found) || !isAlnum(rune(found[end])) && found[end] != '/' {
					found = found[:i]
					break
				}
				i = end - 1
			}
		}
		for {
			trimmed := backpedal(found)
			if trimmed == found {
				break
			}
			found = trimmed
		}
		if www {
			return found, "http://" + found
		}
		return found, found
	case !isAlnum(before) && (bytes.HasPrefix(s, []byte("mailto:")) || bytes.HasPrefix(s, []byte("xmpp:"))):
		scheme := bytes.IndexByte(s, ':') + 1
		n := scanMail(s[scheme:], false)
		if n == 0 {
			return "", ""
		}
		n += scheme
		if s[0] == 'x' && n < len(s) && s[n] == '/' {
			end := n + 1
			for end < len(s) && (isAlnum(rune(s[end])) || s[end] == '@' || s[end] == '.') {
				end++
			}
			if end > n+1 {
				n = end
			}
		}
		return string(s[:n]), string(s[:n])
	case !(before < 128 && isLocal(byte(before))) && !bytes.HasPrefix(s, []byte("_")):
		// After an opening `_` the closing one is not part of the domain. A leading `_` itself opens emphasis.
		if n := scanMail(s, before == '_'); n > 0 {
			return string(s[:n]), "mailto:" + string(s[:n])
		}
	}
	return "", ""
}

func isAlnum(r rune) bool { return r < 128 && (unicode.IsLetter(r) || unicode.IsDigit(r)) }

func isLocal(c byte) bool { return isAlnum(rune(c)) || c == '.' || c == '+' || c == '-' }

func isWord(c byte) bool { return isAlnum(rune(c)) || c == '_' }

// scanMail gives the length of the mail address at the start of s, 0 if there is none: a local part, `@`, and a domain
// of at least two labels that ends in a letter or digit and is not followed by more of a name.
func scanMail(s []byte, emphasised bool) int {
	if len(s) == 0 {
		return 0
	}
	i := 0
	for i < len(s) && (isLocal(s[i]) || s[i] == '_') {
		i++
	}
	if i == 0 || i >= len(s) || s[i] != '@' {
		return 0
	}
	label := func(from int) int {
		for from < len(s) && (isWord(s[from]) || s[from] == '-') {
			from++
		}
		return from
	}
	end := label(i + 1)
	if end == i+1 {
		return 0
	}
	length := 0
	for end < len(s) && s[end] == '.' {
		next := label(end + 1)
		for emphasised && next > end+1 && s[next-1] == '_' {
			next--
		}
		if next == end+1 || !isAlnum(rune(s[next-1])) {
			break
		}
		end, length = next, next
	}
	return length
}

// marked reads the `[` of `[...]` that is no link on its own, so an address can start behind it.
func closesBracket(s []byte) bool {
	at := bytes.IndexAny(s, "[]")
	return at >= 0 && s[at] == ']'
}

// Marks at the end of an address belong to the sentence around it.
func backpedal(s string) string {
	const marks = `?!.,:;*_'"~)`
	i := 0
	for i < len(s) {
		switch c := s[i]; {
		case c == '(':
			end := strings.IndexByte(s[i:], ')')
			if end < 0 {
				return s[:i]
			}
			i += end + 1
		case c == '&':
			if entityAt.MatchString(s[i:]) {
				return s[:i]
			}
			i++
		case strings.IndexByte(marks, c) >= 0:
			end := i + 1
			for end < len(s) && strings.IndexByte(marks, s[end]) >= 0 {
				end++
			}
			if end == len(s) {
				return s[:i]
			}
			i = end
		default:
			i++
		}
	}
	return s
}
