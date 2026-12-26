package core

import (
	"errors"
	"maps"
	"regexp"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/markdown"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	maxRevisions  = 50 // saved states kept per page
	excerptLength = 160
	pageSlugTaken = "A page with this slug already exists"
)

// Cached page HTML has to follow the attachments it embeds: they were deleted or their guest visibility changed.
func init() {
	OnAttachmentsChanged.On(func(c *app.Ctx, ids []string) error {
		c.DB.AfterCommit(func() {
			background("docs.rerender_failed", func(c *app.Ctx) error {
				_, err := rerenderPagesUsing(c, ids)
				return err
			})
		})
		return nil
	})
}

func pageSummaries(c *app.Ctx, rest string, args ...any) ([]contract.DocPageSummary, error) {
	// substr counts characters, which are never more than the UTF-16 units the excerpt is measured in.
	items, err := db.Query[contract.DocPageSummary](c.DB, "SELECT p.id, p.slug, p.title, p.section, p.asset_id, p.room_id, "+
		"p.sort_order, p.guest_visible, p.pinned, p.rev, substr(p.plain_text, 1, "+strconv.Itoa(excerptLength)+"), "+commentCount("doc_page", "p.id")+
		", p.updated_by, coalesce(u.display_name, u.username), p.archived_at, p.created_at, p.updated_at"+
		" FROM doc_pages p LEFT JOIN users u ON u.id = p.updated_by "+rest, args...)
	for i := range items {
		items[i].Excerpt = js.Cut(items[i].Excerpt, excerptLength)
	}
	return items, err
}

func ListPages(c *app.Ctx, q contract.ListPagesQuery) (contract.Page[contract.DocPageSummary], error) {
	var none contract.Page[contract.DocPageSummary]
	var f db.Filter
	if !or(q.IncludeArchived, false) {
		f.Add("p.archived_at IS NULL")
	}
	if q.Section != nil {
		f.Add("p.section = ?", *q.Section)
	}
	if filled(q.AssetID) != nil {
		f.Add("p.asset_id = ?", *q.AssetID)
	}
	if filled(q.RoomID) != nil {
		f.Add("p.room_id = ?", *q.RoomID)
	}
	if q.Pinned != nil {
		f.Add("p.pinned = ?", *q.Pinned)
	}
	rank := map[string]int{}
	if filled(q.Q) != nil {
		ids, err := searchRefs(c, "page", *q.Q, 500)
		if err != nil {
			return none, err
		}
		for i, id := range ids {
			rank[id] = i
		}
		f.Add("p.id IN (?)", db.In(ids))
	}
	items, err := pageSummaries(c, f.Where()+" ORDER BY p.pinned DESC, p.sort_order, lower(p.title), p.id", f.Args...)
	if err != nil {
		return none, err
	}
	slices.SortStableFunc(items, func(a, b contract.DocPageSummary) int { return rank[a.ID] - rank[b.ID] })
	return app.Paginate(items, q.Cursor, q.Limit)
}

func findPage(c *app.Ctx, slug string) (row.DocPage, error) {
	page, err := db.Find[row.DocPage](c.DB, "WHERE slug = ?", slug)
	if err != nil || page == nil {
		return row.DocPage{}, orNotFound(err, "Page")
	}
	return *page, nil
}

// backlinks are the pages that are not archived and link to this one with `[[slug]]`, computed from the sources.
func backlinks(c *app.Ctx, page row.DocPage) ([]contract.PageBacklink, error) {
	candidates, err := db.Query[struct{ ID, Slug, Title, BodyMd string }](c.DB,
		"SELECT id, slug, title, body_md FROM doc_pages WHERE archived_at IS NULL AND id <> ? AND body_md LIKE '%[[%' ORDER BY lower(title), id", page.ID)
	out := []contract.PageBacklink{}
	for _, p := range candidates {
		if slices.Contains(wikiLinkSlugs(p.BodyMd), page.Slug) {
			out = append(out, contract.PageBacklink{ID: p.ID, Slug: p.Slug, Title: p.Title})
		}
	}
	return out, err
}

func pageDetail(c *app.Ctx, page row.DocPage) (contract.DocPage, error) {
	summaries, err := pageSummaries(c, "WHERE p.id = ?", page.ID)
	if err != nil || len(summaries) == 0 {
		return contract.DocPage{}, orNotFound(err, "Page")
	}
	links, err := backlinks(c, page)
	return contract.DocPage{DocPageSummary: summaries[0], BodyMd: page.BodyMd, RenderedHTML: page.RenderedHTMLMember,
		Headings: page.Headings.Member, Backlinks: links}, err
}

func GetPage(c *app.Ctx, slug string) (contract.DocPage, error) {
	page, err := findPage(c, slug)
	if err != nil {
		return contract.DocPage{}, err
	}
	return pageDetail(c, page)
}

func pageSlugUsed(c *app.Ctx, slug string) (bool, error) {
	if slices.Contains(contract.ReservedPageSlugs, slug) {
		return true, nil
	}
	n, err := db.Count[row.DocPage](c.DB, "WHERE slug = ?", slug)
	return n > 0, err
}

func assertPageLinks(c *app.Ctx, assetID, roomID *string) error {
	if err := refer[row.Asset](c, assetID, "assetId", "Asset does not exist"); err != nil {
		return err
	}
	return referRoom(c, roomID)
}

// markdownError is the 400 of a text the renderer refuses.
func markdownError(err error) error {
	switch {
	case errors.Is(err, markdown.ErrTooLarge):
		return app.Invalid("The markdown is too large").With(map[string]any{"code": "too_large"})
	case errors.Is(err, markdown.ErrTooComplex):
		return app.Invalid("The markdown is too complex to render").With(map[string]any{"code": "too_complex"})
	}
	return err
}

// renderMember is the HTML for members: secrets included, links only to attachments that exist.
func renderMember(c *app.Ctx, md string, known map[string]row.Attachment) (string, error) {
	html, err := markdown.Render(md, markdown.Options{
		Secrets: true,
		AttachmentURL: func(id string) string {
			if _, ok := known[id]; !ok {
				return ""
			}
			return "/api/v1/attachments/" + id + "/content"
		},
		PageURL: func(slug string) string { return memberPageURL(Slugify(slug)) },
	})
	return html, markdownError(err)
}

func knownAttachments(c *app.Ctx, md string) (map[string]row.Attachment, error) {
	ids := referencedAttachmentIDs(md)
	if len(ids) == 0 {
		return nil, nil
	}
	return attachmentsByID(c, ids)
}

func headingsOf(md string, secrets bool) ([]contract.Heading, error) {
	found, err := markdown.Headings(md, secrets)
	return mapSlice(found, func(h markdown.Heading) contract.Heading {
		return contract.Heading{ID: h.ID, Level: int64(h.Level), Text: h.Text}
	}), markdownError(err)
}

var mentionsSecret = regexp.MustCompile(`(?i:secret)`)

// renderPage is the columns that cache a page's source: the HTML of both audiences, the plain text without secrets and
// the table of contents per audience.
func renderPage(c *app.Ctx, md string) (db.Set, error) {
	known, err := knownAttachments(c, md)
	if err != nil {
		return nil, err
	}
	member, err := renderMember(c, md, known)
	if err != nil {
		return nil, err
	}
	guest, err := markdown.Render(md, markdown.Options{
		AttachmentURL: func(id string) string {
			if !known[id].GuestVisible {
				return ""
			}
			return guestAttachmentURL(id)
		},
		PageURL: func(slug string) string { return guestPageURL(Slugify(slug)) },
	})
	if err != nil {
		return nil, markdownError(err)
	}
	plain, err := markdown.PlainText(md, false)
	if err != nil {
		return nil, markdownError(err)
	}
	var headings struct {
		Member []contract.Heading `json:"member"`
		Guest  []contract.Heading `json:"guest"`
	}
	if headings.Member, err = headingsOf(md, true); err != nil {
		return nil, err
	}
	headings.Guest = headings.Member
	// Without a mention of "secret" nothing can have been hidden: the guest sees the same headings.
	if mentionsSecret.MatchString(md) {
		if headings.Guest, err = headingsOf(md, false); err != nil {
			return nil, err
		}
	}
	return db.Set{"rendered_html_member": member, "rendered_html_guest": guest, "plain_text": plain, "headings_json": headings}, nil
}

// PreviewPage is what the editor shows while typing: the member rendering and its headings.
func PreviewPage(c *app.Ctx, body contract.PreviewPageRequest) (contract.PreviewPageResponse, error) {
	var out contract.PreviewPageResponse
	known, err := knownAttachments(c, body.BodyMd)
	if err != nil {
		return out, err
	}
	if out.HTML, err = renderMember(c, body.BodyMd, known); err != nil {
		return out, err
	}
	out.Headings, err = headingsOf(body.BodyMd, true)
	return out, err
}

func insertRevision(c *app.Ctx, page row.DocPage) error {
	_, err := db.Insert[row.DocPageRevision](c.DB, db.Set{
		"page_id": page.ID, "rev": page.Rev, "title": page.Title, "body_md": page.BodyMd, "user_id": c.UserID(),
	})
	return err
}

func CreatePage(c *app.Ctx, body contract.CreatePageRequest) (contract.DocPage, error) {
	var none contract.DocPage
	if err := assertPageLinks(c, body.AssetID.V, body.RoomID.V); err != nil {
		return none, err
	}
	var slug string
	used := func(slug string) (bool, error) { return pageSlugUsed(c, slug) }
	if body.Slug == nil {
		var err error
		if slug, err = uniqueSlug(Slugify(body.Title), used); err != nil {
			return none, err
		}
	} else if taken, err := used(*body.Slug); err != nil {
		return none, err
	} else if slug = *body.Slug; taken {
		return none, app.Conflict(pageSlugTaken)
	}
	set, err := renderPage(c, body.BodyMd)
	if err != nil {
		return none, err
	}
	maps.Copy(set, db.From(body))
	set["slug"], set["rev"], set["updated_by"] = slug, 1, c.UserID()
	var page row.DocPage
	err = c.Tx(func() error {
		if page, err = db.Insert[row.DocPage](c.DB, set); err != nil {
			return err
		}
		return insertRevision(c, page)
	})
	if db.IsUnique(err) {
		return none, app.Conflict(pageSlugTaken)
	} else if err != nil {
		return none, err
	}
	return pageDetail(c, page)
}

func revConflict(currentRev int64) error {
	return app.Conflict("The page was changed in the meantime").With(map[string]any{"currentRev": currentRev})
}

func UpdatePage(c *app.Ctx, slug string, patch contract.UpdatePageRequest) (contract.DocPage, error) {
	var none contract.DocPage
	current, err := findPage(c, slug)
	if err != nil {
		return none, err
	}
	if patch.Rev != current.Rev {
		return none, revConflict(current.Rev)
	}
	if err := assertPageLinks(c, patch.AssetID.V, patch.RoomID.V); err != nil {
		return none, err
	}
	if patch.Slug != nil && *patch.Slug != current.Slug {
		if taken, err := pageSlugUsed(c, *patch.Slug); err != nil {
			return none, err
		} else if taken {
			return none, app.Conflict(pageSlugTaken)
		}
	}
	set := db.From(patch, "rev", "archived")
	if patch.BodyMd != nil && *patch.BodyMd != current.BodyMd {
		rendered, err := renderPage(c, *patch.BodyMd)
		if err != nil {
			return none, err
		}
		maps.Copy(set, rendered)
	}
	if patch.Archived != nil {
		set["archived_at"] = archivedAt(c, *patch.Archived, current.ArchivedAt)
	}
	set["rev"], set["updated_by"] = current.Rev+1, c.UserID()
	var saved *row.DocPage
	err = c.Tx(func() error {
		// The guard on rev makes the check above binding: of two concurrent saves one finds no row to update.
		if saved, err = db.UpdateOne[row.DocPage](c.DB, set, "WHERE id = ? AND rev = ?", current.ID, current.Rev); err != nil {
			return err
		}
		if saved == nil {
			latest, err := findPage(c, slug)
			if err != nil {
				return err
			}
			return revConflict(latest.Rev)
		}
		if err := insertRevision(c, *saved); err != nil {
			return err
		}
		_, err := db.Delete[row.DocPageRevision](c.DB, "WHERE page_id = ? AND rev <= ?", saved.ID, saved.Rev-maxRevisions)
		return err
	})
	if db.IsUnique(err) {
		return none, app.Conflict(pageSlugTaken)
	} else if err != nil {
		return none, err
	}
	return pageDetail(c, *saved)
}

// DeletePage removes the page with its revisions, comments and attachments.
func DeletePage(c *app.Ctx, slug string) error {
	page, err := findPage(c, slug)
	if err != nil {
		return err
	}
	if err := deleteByID[row.DocPage](c, page.ID, "Page"); err != nil {
		return err
	}
	return removeOwnedAttachments(c, "page", page.ID)
}

const revisionColumns = "r.rev, r.title, length(cast(r.body_md AS blob)), r.user_id, coalesce(u.display_name, u.username), r.created_at"

const revisionSource = " FROM doc_page_revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.page_id = ?"

func ListPageRevisions(c *app.Ctx, slug string) (contract.ListRevisionsResponse, error) {
	var out contract.ListRevisionsResponse
	page, err := findPage(c, slug)
	if err != nil {
		return out, err
	}
	out.Items, err = db.Query[contract.PageRevisionSummary](c.DB,
		"SELECT "+revisionColumns+revisionSource+" ORDER BY r.rev DESC", page.ID)
	return out, err
}

func GetPageRevision(c *app.Ctx, slug string, rev int64) (contract.PageRevision, error) {
	page, err := findPage(c, slug)
	if err != nil {
		return contract.PageRevision{}, err
	}
	revision, err := db.QueryOne[contract.PageRevision](c.DB,
		"SELECT "+revisionColumns+", r.body_md"+revisionSource+" AND r.rev = ?", page.ID, rev)
	if err != nil || revision == nil {
		return contract.PageRevision{}, orNotFound(err, "Revision")
	}
	return *revision, nil
}

// RestorePageRevision saves an earlier revision's title and markdown as a new revision.
func RestorePageRevision(c *app.Ctx, slug string, rev int64) (contract.DocPage, error) {
	revision, err := GetPageRevision(c, slug, rev)
	if err != nil {
		return contract.DocPage{}, err
	}
	current, err := findPage(c, slug)
	if err != nil {
		return contract.DocPage{}, err
	}
	return UpdatePage(c, slug, contract.UpdatePageRequest{Rev: current.Rev, Title: &revision.Title, BodyMd: &revision.BodyMd})
}

// rerenderPagesUsing renders the cached HTML of the pages that embed one of the attachments again. Only the two HTML
// columns change, and only when the page was not saved in the meantime. It answers how many changed.
func rerenderPagesUsing(c *app.Ctx, attachmentIDs []string) (updated int, err error) {
	done := map[string]bool{}
	for _, id := range attachmentIDs {
		pages, err := db.List[row.DocPage](c.DB, "WHERE body_md LIKE ?", "%attachment:"+id+"%")
		if err != nil {
			return updated, err
		}
		for _, page := range pages {
			if done[page.ID] || !slices.Contains(referencedAttachmentIDs(page.BodyMd), id) {
				continue
			}
			done[page.ID] = true
			rendered, err := renderPage(c, page.BodyMd)
			if err != nil {
				return updated, err
			}
			saved, err := db.Update[row.DocPage](c.DB, db.Set{
				"rendered_html_member": rendered["rendered_html_member"],
				"rendered_html_guest":  rendered["rendered_html_guest"],
				"updated_at":           page.UpdatedAt,
			}, "WHERE id = ? AND rev = ?", page.ID, page.Rev)
			if err != nil {
				return updated, err
			}
			updated += len(saved)
		}
	}
	return updated, nil
}
