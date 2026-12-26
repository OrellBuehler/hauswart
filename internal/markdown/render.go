package markdown

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/yuin/goldmark/ast"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/util"

	"github.com/orellbuehler/hauswart/internal/js"
)

// The HTML of a document is written the way marked writes it; the sanitiser reads it again, so what has to be the same
// is what it keeps: elements, attributes and text.
type writer struct {
	strings.Builder
	source    []byte
	comment   bool
	headingID func(string) string // nil writes headings without one
	// Raw HTML of the text opened a <pre> or <code> (marked does not escape inside), until the end of the block, or an
	// <a> (no links in links), until it is closed.
	raw, inRawLink bool
	inLink         int
	open           bool
}

func (d document) html(comment bool, headingID func(string) string) string {
	w := &writer{source: d.source, comment: comment, headingID: headingID, open: d.open}
	w.blocks(d.root)
	return w.String()
}

// headings visits every heading outside tables with its level and the plain text of its inline marks.
func (d document) headings(visit func(level int, inline string)) {
	w := &writer{source: d.source}
	ast.Walk(d.root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		switch h := n.(type) {
		case *ast.Heading:
			if entering {
				visit(h.Level, w.plain(h))
			}
			return ast.WalkSkipChildren, nil
		case *ast.Paragraph, *ast.TextBlock, *extast.Table:
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
}

func (w *writer) blocks(parent ast.Node) {
	for n := parent.FirstChild(); n != nil; n = n.NextSibling() {
		w.block(n)
	}
}

func (w *writer) block(n ast.Node) {
	w.raw = false
	switch n := n.(type) {
	case *ast.Paragraph:
		w.wrap("<p>", n, "</p>\n")
	case *ast.TextBlock:
		w.inlines(n)
	case *ast.Heading:
		level := strconv.Itoa(n.Level)
		switch {
		case w.comment:
			w.wrap("<p><strong>", n, "</strong></p>\n")
		case w.headingID != nil:
			w.wrap("<h"+level+` id="`+w.headingID(w.plain(n))+`">`, n, "</h"+level+">\n")
		default:
			w.wrap("<h"+level+">", n, "</h"+level+">\n")
		}
	case *ast.Blockquote:
		w.WriteString("<blockquote>\n")
		w.blocks(n)
		w.WriteString("</blockquote>\n")
	case *ast.List:
		tag := "ul"
		start := ""
		if n.IsOrdered() {
			tag = "ol"
			if n.Start != 1 {
				start = ` start="` + strconv.Itoa(n.Start) + `"`
			}
		}
		w.WriteString("<" + tag + start + ">\n")
		w.blocks(n)
		w.WriteString("</" + tag + ">\n")
	case *ast.ListItem:
		w.WriteString("<li>")
		w.blocks(n)
		w.WriteString("</li>\n")
	case *ast.CodeBlock:
		w.code("", n)
	case *ast.FencedCodeBlock:
		language := ""
		if n.Info != nil {
			if fields := strings.Fields(unescape(string(n.Info.Segment.Value(w.source)))); len(fields) > 0 {
				language = fields[0]
			}
		}
		w.code(language, n)
	case *ast.HTMLBlock:
		var html strings.Builder
		for i := range n.Lines().Len() {
			line := n.Lines().At(i)
			html.Write(line.Value(w.source))
		}
		if n.HasClosure() {
			line := n.ClosureLine
			html.Write(line.Value(w.source))
		}
		if w.comment {
			w.WriteString("<p>" + strings.ReplaceAll(js.Trim(Escape(html.String())), "\n", "<br>") + "</p>\n")
			return
		}
		// marked keeps the line break after the block only where no blank line follows.
		next := n.NextSibling()
		if next != nil && next.HasBlankPreviousLines() || next == nil && (w.open || n.Parent().Kind() != ast.KindDocument) {
			w.WriteString(strings.TrimRight(html.String(), "\n"))
		} else {
			w.WriteString(html.String())
		}
	case *ast.ThematicBreak:
		w.WriteString("<hr>\n")
	case *extast.Table:
		w.table(n)
	}
}

func (w *writer) wrap(open string, n ast.Node, close string) {
	w.WriteString(open)
	w.inlines(n)
	w.WriteString(close)
}

func (w *writer) code(language string, n ast.Node) {
	var code strings.Builder
	for i := range n.Lines().Len() {
		line := n.Lines().At(i)
		code.Write(line.Value(w.source))
	}
	text := code.String()
	if text != "" {
		text = strings.TrimSuffix(text, "\n") + "\n"
	}
	w.WriteString("<pre><code")
	if language != "" {
		w.WriteString(` class="language-` + escapeKeeping(language) + `"`)
	}
	w.WriteString(">" + Escape(text) + "</code></pre>\n")
}

func (w *writer) table(table *extast.Table) {
	row := func(n ast.Node, tag string) {
		w.WriteString("<tr>\n")
		column := 0
		for cell := n.FirstChild(); cell != nil; cell = cell.NextSibling() {
			// goldmark gives the cells it fills a short row up with no alignment of their own.
			align := ""
			if a := table.Alignments[column]; a != extast.AlignNone {
				align = ` align="` + a.String() + `"`
			}
			column++
			w.raw = false
			w.wrap("<"+tag+align+">", cell, "</"+tag+">\n")
		}
		w.WriteString("</tr>\n")
	}
	w.WriteString("<table>\n<thead>\n")
	head := table.FirstChild()
	row(head, "th")
	w.WriteString("</thead>\n")
	if head.NextSibling() != nil {
		w.WriteString("<tbody>")
		for n := head.NextSibling(); n != nil; n = n.NextSibling() {
			row(n, "td")
		}
		w.WriteString("</tbody>")
	}
	w.WriteString("</table>\n")
}

func (w *writer) inlines(parent ast.Node) {
	for n := parent.FirstChild(); n != nil; n = n.NextSibling() {
		w.inline(n)
	}
}

func (w *writer) inline(n ast.Node) {
	switch n := n.(type) {
	case *ast.Text:
		value := string(n.Segment.Value(w.source))
		// The blanks in front of a break go, unless a backslash made it.
		backslash := n.Segment.Stop < len(w.source) && w.source[n.Segment.Stop] == '\\'
		if !backslash && (n.HardLineBreak() || n.SoftLineBreak() && w.comment) {
			value = strings.TrimRight(value, " ")
		}
		if n.IsRaw() {
			w.WriteString(Escape(value))
		} else {
			w.WriteString(escapeText(value, w.raw))
		}
		if n.HardLineBreak() || n.SoftLineBreak() && w.comment {
			w.WriteString("<br>")
		} else if n.SoftLineBreak() {
			w.WriteString("\n")
		}
	case *ast.String:
		w.WriteString(escapeKeeping(string(n.Value)))
	case *ast.CodeSpan:
		w.WriteString("<code>" + Escape(w.codeText(n)) + "</code>")
	case *ast.Emphasis:
		tag := "em"
		if n.Level == 2 {
			tag = "strong"
		}
		w.wrap("<"+tag+">", n, "</"+tag+">")
	case *extast.Strikethrough:
		w.wrap("<del>", n, "</del>")
	case *ast.Link:
		w.openLink(string(n.Destination), string(n.Title))
		w.inLink++
		w.inlines(n)
		w.inLink--
		w.WriteString("</a>")
	case *ast.Image:
		w.image(n)
	case *ast.AutoLink:
		label := string(n.Label(w.source))
		href := label
		if n.AutoLinkType == ast.AutoLinkEmail {
			href = "mailto:" + href
		}
		w.WriteString(`<a href="` + Escape(encodeURI(href)) + `">` + Escape(label) + "</a>")
	case *addressLink:
		if w.inLink > 0 || w.inRawLink {
			w.WriteString(escapeKeeping(n.text))
		} else {
			w.WriteString(`<a href="` + Escape(encodeURI(n.href)) + `">` + Escape(n.text) + "</a>")
		}
	case *wikiLink:
		w.wiki(n)
	case *taskBox:
		checked := ""
		if n.checked {
			checked = `checked="" `
		}
		w.WriteString("<input " + checked + `disabled="" type="checkbox"> `)
	case *ast.RawHTML:
		html := w.rawHTML(n)
		w.tag(html)
		if w.comment {
			w.WriteString(Escape(html))
		} else {
			w.WriteString(html)
		}
	default:
		w.inlines(n)
	}
}

func (w *writer) openLink(destination, title string) {
	w.WriteString(`<a href="` + escapeKeeping(encodeURI(unescape(destination))) + `"`)
	if title != "" {
		w.WriteString(` title="` + escapeKeeping(unescape(title)) + `"`)
	}
	w.WriteByte('>')
}

func (w *writer) wiki(n *wikiLink) {
	w.WriteString(`<a href="wiki:` + EncodeURIComponent(n.slug) + `">` + Escape(n.label) + "</a>")
}

func (w *writer) image(n *ast.Image) {
	destination, title := string(n.Destination), string(n.Title)
	// Reading a comment loads nothing from outside: an image is a link to it.
	if w.comment {
		label := js.Trim(DecodeEntities(w.plain(n)))
		if label == "" {
			label = unescape(destination)
		}
		w.openLink(destination, title)
		w.WriteString(escapeKeeping(label) + "</a>")
		return
	}
	var alt strings.Builder
	w.alt(&alt, n)
	w.WriteString(`<img src="` + escapeKeeping(encodeURI(unescape(destination))) + `" alt="` + escapeKeeping(alt.String()) + `"`)
	if title != "" {
		w.WriteString(` title="` + escapeKeeping(unescape(title)) + `"`)
	}
	w.WriteByte('>')
}

// The text of an image's description, with what must stay as typed escaped already.
func (w *writer) alt(out *strings.Builder, parent ast.Node) {
	for n := parent.FirstChild(); n != nil; n = n.NextSibling() {
		switch n := n.(type) {
		case *ast.Text:
			out.WriteString(escapeText(string(n.Segment.Value(w.source)), false))
			if n.SoftLineBreak() || n.HardLineBreak() {
				out.WriteByte('\n')
			}
		case *ast.CodeSpan:
			out.WriteString(Escape(w.codeText(n)))
		case *ast.AutoLink:
			out.WriteString(Escape(string(n.Label(w.source))))
		case *addressLink:
			out.WriteString(Escape(n.text))
		case *ast.RawHTML:
			out.WriteString(w.rawHTML(n))
		case *wikiLink:
			link := &writer{}
			link.wiki(n)
			out.WriteString(link.String())
		default:
			w.alt(out, n)
		}
	}
}

// plain is the text of inline marks without them, as headings and image labels read; character references stay.
func (w *writer) plain(parent ast.Node) string {
	var out strings.Builder
	var walk func(ast.Node)
	walk = func(parent ast.Node) {
		for n := parent.FirstChild(); n != nil; n = n.NextSibling() {
			switch n := n.(type) {
			case *ast.Text:
				out.WriteString(unescape(string(n.Segment.Value(w.source))))
				switch {
				case n.HardLineBreak() || n.SoftLineBreak() && w.comment:
					out.WriteByte(' ')
				case n.SoftLineBreak():
					out.WriteByte('\n')
				}
			case *ast.String:
				out.Write(n.Value)
			case *ast.CodeSpan:
				out.WriteString(w.codeText(n))
			case *ast.AutoLink:
				out.Write(n.Label(w.source))
			case *addressLink:
				out.WriteString(n.text)
			case *wikiLink:
				out.WriteString(n.label)
			case *ast.RawHTML:
				out.WriteString(DecodeEntities(sanitize(w.rawHTML(n), spacePolicy)))
			default:
				walk(n)
			}
		}
	}
	walk(parent)
	return out.String()
}

func (w *writer) codeText(n *ast.CodeSpan) string {
	var out strings.Builder
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		if t, ok := c.(*ast.Text); ok {
			out.Write(t.Segment.Value(w.source))
		}
	}
	return strings.ReplaceAll(out.String(), "\n", " ")
}

func (w *writer) rawHTML(n *ast.RawHTML) string {
	var out strings.Builder
	for i := range n.Segments.Len() {
		segment := n.Segments.At(i)
		out.Write(segment.Value(w.source))
	}
	return out.String()
}

var (
	openAnchor  = regexp.MustCompile(`(?i)^<a `)
	closeAnchor = regexp.MustCompile(`(?i)^</a>`)
	openRaw     = regexp.MustCompile(`(?i)^<(pre|code|kbd|script)(\s|>)`)
	closeRaw    = regexp.MustCompile(`(?i)^</(pre|code|kbd|script)(\s|>)`)
)

func (w *writer) tag(html string) {
	switch {
	case openAnchor.MatchString(html):
		w.inRawLink = true
	case closeAnchor.MatchString(html):
		w.inRawLink = false
	case openRaw.MatchString(html):
		w.raw = true
	case closeRaw.MatchString(html):
		w.raw = false
	}
}

// Backslashes in front of ASCII punctuation go.
func unescape(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) && util.IsPunct(s[i+1]) {
			i++
		}
		out = append(out, s[i])
	}
	return string(out)
}

var reference = regexp.MustCompile(`^&(#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);`)

// escapeKeeping escapes what would be markup and leaves character references as typed.
func escapeKeeping(s string) string {
	if !strings.ContainsAny(s, `<>"'&`) {
		return s
	}
	var out strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '&' && reference.MatchString(s[i:]) {
			out.WriteByte('&')
			continue
		}
		out.WriteString(Escape(s[i : i+1]))
	}
	return out.String()
}

// Running text: an escaped character stands for itself, so it cannot begin a character reference. The rest is written
// as it is after a raw <pre> or <code>.
func escapeText(s string, raw bool) string {
	var out strings.Builder
	start := 0
	plain := func(end int) {
		if raw {
			out.WriteString(s[start:end])
		} else {
			out.WriteString(escapeKeeping(s[start:end]))
		}
	}
	for i := 0; i+1 < len(s); i++ {
		if s[i] == '\\' && util.IsPunct(s[i+1]) {
			plain(i)
			out.WriteString(Escape(s[i+1 : i+2]))
			i++
			start = i + 1
		}
	}
	plain(len(s))
	return out.String()
}

func encode(s, keep string) string {
	const hexDigits = "0123456789ABCDEF"
	var out strings.Builder
	for i := range len(s) {
		c := s[i]
		if isAlnum(rune(c)) || strings.IndexByte(keep, c) >= 0 {
			out.WriteByte(c)
		} else {
			out.Write([]byte{'%', hexDigits[c>>4], hexDigits[c&15]})
		}
	}
	return out.String()
}

// encodeURI as marked applies it to an address: what is percent encoded already stays.
func encodeURI(s string) string { return encode(s, ";,/?:@&=+$-_.!~*'()#%") }

// EncodeURIComponent is JavaScript's, for what goes into a link later.
func EncodeURIComponent(s string) string { return encode(s, "-_.!~*'()") }
