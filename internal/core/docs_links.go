package core

import (
	"regexp"
	"strings"

	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/markdown"
)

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
