package core

import (
	"container/list"
	"crypto/sha256"
	"errors"
	"regexp"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/markdown"
)

const (
	noteMaxChars   = 20_000 // longer texts are shown as plain paragraphs
	noteMaxEntries = 2000
	noteMaxBytes   = 8 << 20
)

type cachedNote struct {
	key  [sha256.Size]byte
	html string
}

// notes keeps renderings: they are a function of the text alone, the least recently used go first.
var notes = struct {
	sync.Mutex
	order *list.List
	byKey map[[sha256.Size]byte]*list.Element
	bytes int
}{order: list.New(), byKey: map[[sha256.Size]byte]*list.Element{}}

func noteSize(html string) int { return sha256.Size + 2*len(html) }

// noteHTML is the HTML a client shows for a note or description (the comment profile), nil for no text.
func noteHTML(md *string) *string {
	if md == nil || js.Trim(*md) == "" {
		return nil
	}
	key := sha256.Sum256([]byte(*md))
	notes.Lock()
	if hit := notes.byKey[key]; hit != nil {
		notes.order.MoveToFront(hit)
		notes.Unlock()
		return new(hit.Value.(cachedNote).html)
	}
	notes.Unlock()
	html := renderNote(*md)
	if noteSize(html) > noteMaxBytes {
		return &html
	}
	notes.Lock()
	defer notes.Unlock()
	if notes.byKey[key] == nil {
		notes.byKey[key] = notes.order.PushFront(cachedNote{key, html})
		notes.bytes += noteSize(html)
	}
	for notes.order.Len() > noteMaxEntries || notes.bytes > noteMaxBytes {
		oldest := notes.order.Remove(notes.order.Back()).(cachedNote)
		delete(notes.byKey, oldest.key)
		notes.bytes -= noteSize(oldest.html)
	}
	return &html
}

// renderNote renders a comment or note for members; a text that cannot be rendered stays readable as plain paragraphs.
func renderNote(md string) string {
	code := "too_long"
	if js.Len(md) <= noteMaxChars {
		html, err := markdown.Render(md, markdown.Options{
			Comment: true,
			Secrets: true,
			PageURL: func(slug string) string { return memberPageURL(Slugify(slug)) },
		})
		if err == nil {
			return html
		}
		code = "too_large"
		if errors.Is(err, markdown.ErrTooComplex) {
			code = "too_complex"
		}
	}
	logs.Warn("markdown.render_fallback", "code", code)
	return plainNoteHTML(md)
}

var (
	lineBreaks = strings.NewReplacer("\r\n", "\n", "\r", "\n")
	blankLines = regexp.MustCompile(`\n{2,}`)
)

// plainNoteHTML is the text as paragraphs of escaped plain text: it never contains markup of the author's.
func plainNoteHTML(md string) string {
	var out strings.Builder
	for _, paragraph := range blankLines.Split(js.Trim(lineBreaks.Replace(md)), -1) {
		if paragraph == "" {
			continue
		}
		lines := strings.Split(paragraph, "\n")
		for i, line := range lines {
			lines[i] = markdown.Escape(line)
		}
		out.WriteString("<p>" + strings.Join(lines, "<br />") + "</p>\n")
	}
	return out.String()
}

// guestToken stands in cached guest HTML for the token of the guest link, which is not known when a page is saved.
const guestToken = "{token}"

// memberPageURL, guestPageURL and guestAttachmentURL are the links in rendered pages; the token goes in later (fillGuestToken).
func memberPageURL(slug string) string    { return "/docs/" + slug }
func guestPageURL(slug string) string     { return "/g/" + guestToken + "/docs/" + slug }
func guestAttachmentURL(id string) string { return "/g/" + guestToken + "/files/" + id }

func fillGuestToken(html, token string) string {
	return strings.ReplaceAll(html, guestToken, markdown.EncodeURIComponent(token))
}

var attachmentRef = regexp.MustCompile(`(?i:attachment):([A-Za-z0-9_-]{1,64})`)

var wikiLink = regexp.MustCompile(`\[\[([^\[\]\n|]{1,200}?)(?:\|[^\[\]\n]{1,200}?)?\]\]`)

// wikiLinkSlugs are the pages the markdown links to with `[[slug]]` or `[[slug|label]]`, as the renderer reads them.
func wikiLinkSlugs(md string) []string {
	var slugs []string
	for _, m := range wikiLink.FindAllStringSubmatch(md, -1) {
		if target := js.Trim(m[1]); target != "" {
			slugs = append(slugs, Slugify(target))
		}
	}
	return distinct(slugs)
}

// referencedAttachmentIDs are the attachments a page shows or links to.
func referencedAttachmentIDs(md string) []string {
	var ids []string
	for _, m := range attachmentRef.FindAllStringSubmatch(md, -1) {
		ids = append(ids, m[1])
	}
	return distinct(ids)
}
