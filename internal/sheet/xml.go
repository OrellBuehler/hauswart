package sheet

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

/*
 * A strict, linear XML reader for the few parts of an xlsx that are read. It walks the text once from left to right:
 * every token starts where the last one ended and every search starts there too, so a hostile part costs time in
 * proportion to its size. It skips comments and processing instructions, reads CDATA sections as text, and refuses a
 * DOCTYPE, a "<" inside an attribute value, a name over maxName characters, more than maxAttributes attributes, elements
 * nested deeper than maxDepth and a close tag that does not match its open tag.
 */

const (
	maxName       = 256
	maxDepth      = 256
	maxAttributes = 64
)

type token int

const (
	tokenEnd token = iota
	tokenOpen
	tokenClose
	tokenText
)

type attribute struct{ name, value string }

type xmlReader struct {
	xml   string
	pos   int
	stack []string
	// scopes are the namespace declarations of each open element (nil where it declares none), in step with stack.
	scopes                       []map[string]string
	text                         string
	cdata, sawRoot, pendingClose bool
	name                         string
	selfClosing                  bool
	attributes                   []attribute
}

func localName(name string) string {
	if _, after, ok := strings.Cut(name, ":"); ok {
		return after
	}
	return name
}

// local is the name of the element just opened or closed, without its prefix.
func (r *xmlReader) local() string { return localName(r.name) }

// resolve is the namespace a prefix stands for where the element just opened is ("" for none).
func (r *xmlReader) resolve(prefix string) string {
	if prefix == "xml" {
		return "http://www.w3.org/XML/1998/namespace"
	}
	for _, scope := range slices.Backward(r.scopes) {
		if uri, ok := scope[prefix]; ok {
			return uri
		}
	}
	return ""
}

func (r *xmlReader) namespace() string {
	prefix, _, ok := strings.Cut(r.name, ":")
	if !ok {
		prefix = ""
	}
	return r.resolve(prefix)
}

// attr is an attribute without a prefix of the element just opened.
func (r *xmlReader) attr(name string) (string, bool) {
	for _, a := range r.attributes {
		if a.name == name {
			return unescapeXML(a.value), true
		}
	}
	return "", false
}

// attrIn is a prefixed attribute in one of these namespaces, as r:id.
func (r *xmlReader) attrIn(local string, namespaces []string) string {
	for _, a := range r.attributes {
		prefix, rest, ok := strings.Cut(a.name, ":")
		if ok && rest == local && slices.Contains(namespaces, r.resolve(prefix)) {
			return unescapeXML(a.value)
		}
	}
	return ""
}

// content is the text just read, references resolved (a CDATA section as it is).
func (r *xmlReader) content() string {
	if r.cdata {
		return r.text
	}
	return unescapeXML(r.text)
}

// isNameByte: letters, digits, "_-.:" and everything outside ASCII.
func isNameByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= ':' || c == '_' || c == '-' ||
		c == '.' || c >= utf8.RuneSelf
}

func isXMLSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' }

func (r *xmlReader) at(i int) byte {
	if i < len(r.xml) {
		return r.xml[i]
	}
	return 0
}

func (r *xmlReader) readName(from int) (int, error) {
	i, n := from, 0
	for i < len(r.xml) && isNameByte(r.xml[i]) {
		if n += unitsOf(r.xml[i]); n > maxName {
			return 0, unreadable()
		}
		i++
	}
	if i == from {
		return 0, unreadable()
	}
	return i, nil
}

func (r *xmlReader) skipSpace(i int) int {
	for i < len(r.xml) && isXMLSpace(r.xml[i]) {
		i++
	}
	return i
}

func (r *xmlReader) pop() string {
	n := len(r.stack) - 1
	name := r.stack[n]
	r.stack, r.scopes = r.stack[:n], r.scopes[:n]
	return name
}

// past moves behind the next end mark from `from` on and returns what stood before it.
func (r *xmlReader) past(from int, mark string) (string, error) {
	n := strings.Index(r.xml[from:], mark)
	if n < 0 {
		return "", unreadable()
	}
	r.pos = from + n + len(mark)
	return r.xml[from : from+n], nil
}

// next reads a token. A self-closing element is followed by its close.
func (r *xmlReader) next() (token, error) {
	if r.pendingClose {
		r.pendingClose = false
		r.name = r.pop()
		return tokenClose, nil
	}
	for {
		if r.pos >= len(r.xml) {
			if len(r.stack) > 0 {
				return tokenEnd, unreadable()
			}
			return tokenEnd, nil
		}
		rest := r.xml[r.pos:]
		if rest[0] != '<' {
			n := strings.IndexByte(rest, '<')
			if n < 0 {
				n = len(rest)
			}
			r.text, r.cdata = rest[:n], false
			r.pos += n
			return tokenText, nil
		}
		switch r.at(r.pos + 1) {
		case '!':
			if strings.HasPrefix(rest, "<!--") {
				if _, err := r.past(r.pos+4, "-->"); err != nil {
					return tokenEnd, err
				}
				continue
			}
			if strings.HasPrefix(rest, "<![CDATA[") {
				text, err := r.past(r.pos+9, "]]>")
				r.text, r.cdata = text, true
				return tokenText, err
			}
			return tokenEnd, unreadable()
		case '?':
			if _, err := r.past(r.pos+2, "?>"); err != nil {
				return tokenEnd, err
			}
		case '/':
			nameEnd, err := r.readName(r.pos + 2)
			if err != nil {
				return tokenEnd, err
			}
			name := r.xml[r.pos+2 : nameEnd]
			end := r.skipSpace(nameEnd)
			if r.at(end) != '>' || len(r.stack) == 0 || r.pop() != name {
				return tokenEnd, unreadable()
			}
			r.pos, r.name = end+1, name
			return tokenClose, nil
		default:
			return tokenOpen, r.openTag()
		}
	}
}

func (r *xmlReader) openTag() error {
	nameEnd, err := r.readName(r.pos + 1)
	if err != nil {
		return err
	}
	r.name = r.xml[r.pos+1 : nameEnd]
	r.attributes = r.attributes[:0]
	i := nameEnd
	for {
		before := i
		i = r.skipSpace(i)
		if c := r.at(i); c == '>' || c == '/' && r.at(i+1) == '>' {
			r.selfClosing = c == '/'
			r.pos = i + 1
			if r.selfClosing {
				r.pos++
			}
			break
		}
		if i == before {
			return unreadable()
		}
		attrEnd, err := r.readName(i)
		if err != nil {
			return err
		}
		name := r.xml[i:attrEnd]
		i = r.skipSpace(attrEnd)
		if r.at(i) != '=' {
			return unreadable()
		}
		i = r.skipSpace(i + 1)
		quote := r.at(i)
		if quote != '"' && quote != '\'' {
			return unreadable()
		}
		n := strings.IndexByte(r.xml[i+1:], quote)
		if n < 0 {
			return unreadable()
		}
		value := r.xml[i+1 : i+1+n]
		if strings.IndexByte(value, '<') >= 0 || len(r.attributes) >= maxAttributes {
			return unreadable()
		}
		r.attributes = append(r.attributes, attribute{name, value})
		i += n + 2
	}
	if len(r.stack) == 0 {
		if r.sawRoot {
			return unreadable()
		}
		r.sawRoot = true
	}
	if len(r.stack) >= maxDepth {
		return unreadable()
	}
	var declared map[string]string
	for _, a := range r.attributes {
		prefix, ok := strings.CutPrefix(a.name, "xmlns:")
		if ok || a.name == "xmlns" {
			if declared == nil {
				declared = map[string]string{}
			}
			if !ok {
				prefix = ""
			}
			declared[prefix] = unescapeXML(a.value)
		}
	}
	r.scopes = append(r.scopes, declared)
	r.stack = append(r.stack, r.name)
	r.pendingClose = r.selfClosing
	return nil
}

// skipElement reads past the rest of the element just opened.
func (r *xmlReader) skipElement() error {
	depth := len(r.stack)
	for len(r.stack) >= depth {
		t, err := r.next()
		if err != nil {
			return err
		}
		if t == tokenEnd {
			return unreadable()
		}
	}
	return nil
}

// reference reads `&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});` at the head of s.
func reference(s string) (r rune, length int) {
	end := strings.IndexByte(s[:min(len(s), 11)], ';')
	if end < 0 {
		return 0, 0
	}
	name := s[1:end]
	number := func(digits string, base, most int) (rune, int) {
		if len(digits) < 1 || len(digits) > most || digits[0] == '+' || digits[0] == '-' {
			return 0, 0
		}
		v, err := strconv.ParseUint(digits, base, 32)
		if err != nil || v > math.MaxInt32 || v > utf8.MaxRune {
			return 0, 0
		}
		return rune(v), end + 1
	}
	switch {
	case strings.HasPrefix(name, "#x"):
		return number(name[2:], 16, 6)
	case strings.HasPrefix(name, "#"):
		return number(name[1:], 10, 7)
	}
	switch name {
	case "lt":
		return '<', end + 1
	case "gt":
		return '>', end + 1
	case "amp":
		return '&', end + 1
	case "quot":
		return '"', end + 1
	case "apos":
		return '\'', end + 1
	}
	return 0, 0
}

// unescapeXML resolves the five entities and numeric references; anything else stays as written.
func unescapeXML(s string) string {
	at := strings.IndexByte(s, '&')
	if at < 0 {
		return s
	}
	out := append(make([]byte, 0, len(s)), s[:at]...)
	for i := at; i < len(s); {
		if s[i] == '&' {
			if r, n := reference(s[i:]); n > 0 {
				out = appendUnit(out, uint32(r))
				i += n
				continue
			}
		}
		out = append(out, s[i])
		i++
	}
	return string(out)
}
