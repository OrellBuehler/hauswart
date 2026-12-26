// Package markdown turns the Markdown of pages, comments and notes into the HTML the TypeScript server made of it
// (marked, then sanitize-html), and reads its plain text and its headings.
package markdown

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/js"
)

const (
	// MaxBytes is the longest text that is rendered.
	MaxBytes = 200 * 1024
	// Lines nested deeper than this are read as plain text.
	maxNesting = 20
)

var (
	ErrTooLarge = fmt.Errorf("Markdown exceeds %d bytes", MaxBytes)
	// ErrTooComplex stands for a text that would take seconds to read.
	ErrTooComplex = errors.New("too_complex")
)

type Heading struct {
	ID    string `json:"id"`
	Level int    `json:"level"`
	Text  string `json:"text"`
}

type Options struct {
	// Comment is the profile for comments and notes: one text without blocks, a line break stays one, raw HTML is
	// shown as typed, headings are bold lines and images are links.
	Comment bool
	// Secrets shows `:::secret` blocks. Comments have none.
	Secrets bool
	// The address of `attachment:<id>` and of `[[slug]]`; "" (or a nil function) when there is nothing to link to.
	AttachmentURL, PageURL func(string) string
}

// Render gives the sanitised HTML of a text.
func Render(md string, o Options) (string, error) {
	if len(md) > MaxBytes {
		return "", ErrTooLarge
	}
	var segments []segment
	if !o.Comment {
		segments = splitBlocks(md, o.Secrets)
	} else if js.Trim(md) != "" {
		segments = []segment{{text: newlines(md)}}
	}
	documents, err := parse(texts(segments, nil))
	if err != nil {
		return "", err
	}
	// Heading ids are stamped with a random prefix, so that an id written by the author is dropped.
	var random [16]byte
	rand.Read(random[:]) // never fails
	nonce := "hw-" + hex.EncodeToString(random[:]) + "-"
	policy := renderPolicy(o, nonce)
	ids := slugCounter{}
	next := 0
	var out strings.Builder
	var assemble func([]segment)
	assemble = func(nodes []segment) {
		for _, node := range nodes {
			if node.block == "" {
				d := documents[next]
				next++
				out.WriteString(sanitize(d.html(o.Comment, func(text string) string { return nonce + ids.next(text) }), policy))
				continue
			}
			out.WriteString(`<div class="` + calloutClass[node.block] + `">`)
			assemble(node.children)
			out.WriteString("</div>\n")
		}
	}
	assemble(segments)
	return out.String(), nil
}

var (
	blockEnd    = regexp.MustCompile(`(?i)</(?:p|li|h[1-6]|td|th|tr|blockquote|pre|summary|details|ul|ol|table)>|<(?:br|hr)[\t\n\v\f\r ]*/?>`)
	textPolicy  = policy{nonText: []string{"script", "style", "textarea", "option", "noscript"}}
	spacePolicy = policy{nonText: defaultNonText}
)

// PlainText is the visible text of a page on one line, for the search index and excerpts. It is not safe to put into
// HTML as it is.
func PlainText(md string, secrets bool) (string, error) {
	documents, err := pageDocuments(md, secrets)
	if err != nil {
		return "", err
	}
	parts := make([]string, len(documents))
	for i, d := range documents {
		parts[i] = sanitize(blockEnd.ReplaceAllString(d.html(false, nil), "$0 "), textPolicy)
	}
	return strings.Join(strings.FieldsFunc(DecodeEntities(strings.Join(parts, " ")), isSpace), " "), nil
}

// Headings are those of the visible text, with the ids Render puts on them.
func Headings(md string, secrets bool) ([]Heading, error) {
	documents, err := pageDocuments(md, secrets)
	if err != nil {
		return nil, err
	}
	ids := slugCounter{}
	out := []Heading{}
	for _, d := range documents {
		d.headings(func(level int, inline string) {
			text := strings.Join(strings.FieldsFunc(DecodeEntities(inline), isSpace), " ")
			out = append(out, Heading{ID: ids.next(inline), Level: level, Text: text})
		})
	}
	return out, nil
}

func pageDocuments(md string, secrets bool) ([]document, error) {
	if len(md) > MaxBytes {
		return nil, ErrTooLarge
	}
	return parse(texts(splitBlocks(md, secrets), nil))
}

// What JavaScript's `\s` matches.
func isSpace(r rune) bool {
	return unicode.Is(unicode.Zs, r) || r == '\t' || r == '\n' || r == '\v' || r == '\f' || r == '\r' || r == 0x2028 ||
		r == 0x2029 || r == 0xfeff
}

func newlines(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
}

var escaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;")

// Escape writes a text into HTML.
func Escape(s string) string { return escaper.Replace(s) }

var entity = regexp.MustCompile(`(?i)&(amp|lt|gt|quot|apos|nbsp|#39|#x27|#\d{1,7}|#x[0-9a-f]{1,6});`)

// DecodeEntities reads the few character references a rendering writes, and numeric ones.
func DecodeEntities(s string) string {
	return entity.ReplaceAllStringFunc(s, func(m string) string {
		switch name := strings.ToLower(m[1 : len(m)-1]); name {
		case "amp":
			return "&"
		case "lt":
			return "<"
		case "gt":
			return ">"
		case "quot":
			return `"`
		case "apos", "#39", "#x27":
			return "'"
		case "nbsp":
			return " "
		default:
			digits, base := name[1:], 10
			if name[1] == 'x' {
				digits, base = name[2:], 16
			}
			code, err := strconv.ParseInt(digits, base, 32)
			if err != nil || code <= 0 || code > unicode.MaxRune {
				return ""
			}
			return string(rune(code))
		}
	})
}

var umlauts = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "ß", "ss", "æ", "ae", "œ", "oe", "ø", "o", "å", "a")

var notSlug = regexp.MustCompile(`[^a-z0-9]+`)

// The id of a heading.
func slugify(text string) string {
	text = umlauts.Replace(norm.NFC.String(strings.ToLower(text)))
	text = strings.Map(func(r rune) rune {
		if r >= 0x300 && r <= 0x36f {
			return -1
		}
		return r
	}, norm.NFKD.String(text))
	if text = strings.Trim(notSlug.ReplaceAllString(text, "-"), "-"); text == "" {
		return "section"
	}
	return text
}

// The ids of the headings of one text, numbered where two read the same.
type slugCounter struct{ used, repeats map[string]int }

func (c *slugCounter) next(text string) string {
	if c.used == nil {
		c.used, c.repeats = map[string]int{}, map[string]int{}
	}
	base := "h-" + slugify(text)
	id := base
	for c.used[id] > 0 {
		c.repeats[base]++
		id = base + "-" + strconv.Itoa(c.repeats[base])
	}
	c.used[id]++
	return id
}

// limitNesting escapes the first quote or list marker of a line that nests deeper than maxNesting, which makes it
// plain text. A cheap estimate that counts too much rather than too little.
func limitNesting(text string) string {
	var out strings.Builder
	copied, start := 0, 0
	for start <= len(text) {
		end := len(text)
		if i := strings.IndexByte(text[start:], '\n'); i >= 0 {
			end = start + i
		}
		if depth, at := scanLine(text, start, end); depth > maxNesting && at >= 0 {
			out.WriteString(text[copied:at])
			out.WriteByte('\\')
			copied = at
		}
		start = end + 1
	}
	if out.Len() == 0 {
		return text
	}
	out.WriteString(text[copied:])
	return out.String()
}

// The markers and half the indentation in front of the first one, and where to escape (-1 without a marker).
func scanLine(text string, i, end int) (depth, escapeAt int) {
	blank := func(at int) bool { return at >= end || text[at] == ' ' || text[at] == '\t' }
	markers, columns := 0, 0
	escapeAt = -1
	mark := func(at int) {
		if escapeAt < 0 {
			escapeAt = at
		}
		markers++
	}
scan:
	for i < end {
		switch c := text[i]; {
		case c == ' ' || c == '\t':
			if markers == 0 {
				if c == '\t' {
					columns += 4
				} else {
					columns++
				}
			}
			i++
		case c == '>':
			mark(i)
			i++
		case (c == '-' || c == '*' || c == '+') && blank(i+1):
			mark(i)
			i++
		case c >= '0' && c <= '9':
			j := i
			for j < end && j-i < 9 && text[j] >= '0' && text[j] <= '9' {
				j++
			}
			if j >= end || (text[j] != '.' && text[j] != ')') || !blank(j+1) {
				break scan
			}
			mark(j)
			i = j + 1
		default:
			break scan
		}
	}
	if markers == 0 {
		escapeAt = -1
	}
	return markers + columns/2, escapeAt
}

// A part of a page: a text, or a block that wraps parts.
type segment struct {
	block    string
	text     string
	children []segment
}

func texts(segments []segment, out []string) []string {
	for _, s := range segments {
		if s.block == "" {
			out = append(out, s.text)
		} else {
			out = texts(s.children, out)
		}
	}
	return out
}

const maxBlockDepth = 8

var calloutClass = map[string]string{"secret": "secret", "warning": "callout callout-warning", "info": "callout callout-info"}

var (
	fenceOpen  = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})(.*)$")
	fenceClose = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})[ \t]*$")
	blockOpen  = regexp.MustCompile(`^ {0,3}:{3,}[ \t]*([A-Za-z][A-Za-z0-9_-]*)`)
	blockClose = regexp.MustCompile(`^ {0,3}:{3,}[ \t]*$`)
	// `:::secret` after any mix of blanks, quote and list markers, followed by anything.
	secretMarker = regexp.MustCompile(`(?i)^(?:[\s\v\p{Zs}\x{2028}\x{2029}\x{feff}>]|(?:[-*+]|\d{1,9}[.)])[\s\v\p{Zs}\x{2028}\x{2029}\x{feff}])*:{3,}[\s\v\p{Zs}\x{2028}\x{2029}\x{feff}]*secret`)
)

type blockFrame struct {
	kind     string // "" for a block that only passes its parts on, and for the text itself
	hidden   bool
	children []segment
	buffer   []string
	// Of a secret opened for a reader who may not see it: the code fence around it, restored when it closes.
	outer    string
	restores bool
}

func (f *blockFrame) flush() {
	if len(f.buffer) == 0 {
		return
	}
	text := strings.Join(f.buffer, "\n")
	f.buffer = nil
	if js.Trim(text) != "" {
		f.children = append(f.children, segment{text: text})
	}
}

// splitBlocks cuts a page at its `:::kind` blocks. Hiding secrets fails closed: any line that starts with `:::secret`
// opens a secret whatever code fence or HTML block it is in, an unclosed one runs to the end, and what is hidden is
// dropped before any Markdown is read.
func splitBlocks(md string, showSecrets bool) []segment {
	stack := []*blockFrame{{}}
	fence := "" // the run that opened the code fence we are in
	wrappers := 0
	pop := func() {
		f := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if f.hidden {
			return
		}
		f.flush()
		parent := stack[len(stack)-1]
		if f.kind == "" {
			parent.children = append(parent.children, f.children...)
		} else {
			parent.children = append(parent.children, segment{block: f.kind, children: f.children})
		}
	}
	for line := range strings.SplitSeq(newlines(md), "\n") {
		current := stack[len(stack)-1]
		keep := func() {
			if !current.hidden {
				current.buffer = append(current.buffer, line)
			}
		}
		if !showSecrets && !current.hidden && secretMarker.MatchString(line) {
			stack = append(stack, &blockFrame{hidden: true, outer: fence, restores: true})
			fence = ""
			continue
		}
		if fence != "" {
			if m := fenceClose.FindStringSubmatch(line); m != nil && m[1][0] == fence[0] && len(m[1]) >= len(fence) {
				fence = ""
			}
			keep()
			continue
		}
		if m := fenceOpen.FindStringSubmatch(line); m != nil && !(m[1][0] == '`' && strings.Contains(m[2], "`")) {
			fence = m[1]
			keep()
			continue
		}
		if m := blockOpen.FindStringSubmatch(line); m != nil {
			name := strings.ToLower(m[1])
			hidden := current.hidden || name == "secret" && !showSecrets
			if _, known := calloutClass[name]; !known || wrappers >= maxBlockDepth {
				name = ""
			} else {
				wrappers++
			}
			if !hidden {
				current.flush()
			}
			stack = append(stack, &blockFrame{kind: name, hidden: hidden})
			continue
		}
		if blockClose.MatchString(line) && len(stack) > 1 {
			if current.kind != "" {
				wrappers--
			}
			if current.restores {
				fence = current.outer
			}
			pop()
			continue
		}
		keep()
	}
	for len(stack) > 1 {
		pop()
	}
	stack[0].flush()
	return stack[0].children
}

var (
	urlControl   = regexp.MustCompile(`[\x00-\x1f\x7f-\x{9f}]`)
	urlScheme    = regexp.MustCompile(`(?i)^([a-z][a-z0-9+.-]*):`)
	attachment   = regexp.MustCompile(`(?i)^attachment:(.*)$`)
	wikiTarget   = regexp.MustCompile(`(?i)^wiki:(.*)$`)
	attachID     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	listStart    = regexp.MustCompile(`^\d{1,9}$`)
	linkSchemes  = []string{"http", "https", "mailto", "tel"}
	imageSchemes = []string{"http", "https"}
)

// The address, trimmed, when its scheme is allowed or it is relative; "" otherwise. Control characters are refused
// because browsers drop tabs and line breaks inside an address.
func checkURL(value string, schemes []string) string {
	if urlControl.MatchString(value) {
		return ""
	}
	value = js.Trim(value)
	if len(value) >= 2 && strings.IndexByte(`/\`, value[0]) >= 0 && strings.IndexByte(`/\`, value[1]) >= 0 {
		return ""
	}
	if m := urlScheme.FindStringSubmatch(value); m != nil && !slices.Contains(schemes, strings.ToLower(m[1])) {
		return ""
	}
	return value
}

// What an address of a text becomes: an attachment and a page are looked up, the rest is checked as it is.
func target(o Options, value string, schemes []string) string {
	trimmed := js.Trim(value)
	if m := attachment.FindStringSubmatch(trimmed); m != nil {
		id := js.Trim(m[1])
		if !attachID.MatchString(id) || o.AttachmentURL == nil {
			return ""
		}
		return checkURL(o.AttachmentURL(id), schemes)
	}
	if m := wikiTarget.FindStringSubmatch(trimmed); m != nil {
		slug, err := url.PathUnescape(m[1])
		if err != nil || !utf8.ValidString(slug) {
			return ""
		}
		slug = js.Trim(slug)
		if slug == "" || js.Len(slug) > 200 || urlControl.MatchString(slug) || o.PageURL == nil {
			return ""
		}
		return checkURL(o.PageURL(slug), schemes)
	}
	return checkURL(value, schemes)
}

var (
	pageTags = []string{"h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "ul", "ol", "li", "code", "pre", "blockquote",
		"table", "thead", "tbody", "tr", "th", "td", "a", "img", "hr", "strong", "em", "del", "input", "details",
		"summary"}
	// A comment has no headings, images or details.
	commentTags = slices.DeleteFunc(slices.Clone(pageTags), func(tag string) bool {
		return tag == "img" || tag == "details" || tag == "summary" || len(tag) == 2 && tag[0] == 'h' && tag != "hr"
	})
)

func renderPolicy(o Options, nonce string) policy {
	p := policy{tags: pageTags, nonText: defaultNonText}
	if o.Comment {
		p.tags = commentTags
	}
	p.transform = func(tag string, attrs attributes) (attributes, bool) {
		var out attributes
		set := func(name, value string) { out = append(out, attribute{name, value}) }
		title := func() {
			if t, _ := attrs.get("title"); t != "" {
				set("title", t)
			}
		}
		switch tag {
		case "h1", "h2", "h3", "h4", "h5", "h6":
			if id, _ := attrs.get("id"); len(id) > len(nonce) && strings.HasPrefix(id, nonce) {
				set("id", id[len(nonce):])
			}
		case "ol":
			if start, _ := attrs.get("start"); listStart.MatchString(start) {
				set("start", start)
			}
		case "a":
			raw, ok := attrs.get("href")
			if !ok {
				return nil, false
			}
			href := target(o, raw, linkSchemes)
			if href == "" {
				return nil, false
			}
			set("href", href)
			title()
			if m := urlScheme.FindStringSubmatch(href); m != nil && strings.HasPrefix(strings.ToLower(m[1]), "http") {
				set("target", "_blank")
				set("rel", "noopener noreferrer nofollow")
			}
		case "img":
			raw, ok := attrs.get("src")
			if !ok {
				return nil, false
			}
			src := target(o, raw, imageSchemes)
			if src == "" {
				return nil, false
			}
			alt, _ := attrs.get("alt")
			set("src", src)
			set("alt", alt)
			set("loading", "lazy")
			set("decoding", "async")
			set("referrerpolicy", "no-referrer")
			title()
		case "input":
			if kind, _ := attrs.get("type"); strings.ToLower(kind) != "checkbox" {
				return nil, false
			}
			set("type", "checkbox")
			set("disabled", "disabled")
			if _, ok := attrs.get("checked"); ok {
				set("checked", "checked")
			}
		default:
			return attrs, true
		}
		return out, true
	}
	return p
}
