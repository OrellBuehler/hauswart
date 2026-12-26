package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/markdown"
	"github.com/orellbuehler/hauswart/internal/row"
)

func withUser(c *app.Ctx, id string) *app.Ctx {
	c.User = &app.User{ID: id}
	return c
}

// asThrown is the error as the renderer of TypeScript throws it, before the API turns it into a 400.
func asThrown(err error) error {
	if known := app.AsError(err); known != nil && known.Code == contract.ErrorCodeInvalidRequest {
		switch details, _ := known.Details.(map[string]any); details["code"] {
		case "too_large":
			return app.NewError("too_large", markdown.ErrTooLarge.Error())
		case "too_complex":
			return app.NewError("too_complex", "too_complex")
		}
	}
	return err
}

// Three recorded calls are left out: two saves run at once there, so what they saw is not one state.
func TestPagesAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/pages.json.gz", map[string]any{
		"backlinksOf": func(c *app.Ctx, p struct {
			ID   string `json:"id"`
			Slug string `json:"slug"`
		}) ([]contract.PageBacklink, error) {
			return backlinks(c, row.DocPage{ID: p.ID, Slug: p.Slug})
		},
		"createPage": func(c *app.Ctx, body contract.CreatePageRequest, user string) (contract.DocPage, error) {
			out, err := CreatePage(withUser(c, user), body)
			return out, asThrown(err)
		},
		"updatePage": func(c *app.Ctx, slug string, body contract.UpdatePageRequest, user string) (contract.DocPage, error) {
			out, err := UpdatePage(withUser(c, user), slug, body)
			return out, asThrown(err)
		},
		"restoreRevision": func(c *app.Ctx, slug string, rev int64, user string) (contract.DocPage, error) {
			return RestorePageRevision(withUser(c, user), slug, rev)
		},
		"deletePage":    DeletePage,
		"getPage":       GetPage,
		"getPageDetail": GetPage,
		"listPages": func(c *app.Ctx, q contract.ListPagesQuery, page contract.PaginationQuery) (contract.Page[contract.DocPageSummary], error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListPages(c, q)
		},
		"listRevisions": func(c *app.Ctx, slug string) ([]contract.PageRevisionSummary, error) {
			out, err := ListPageRevisions(c, slug)
			return out.Items, err
		},
		"getRevision":        GetPageRevision,
		"rerenderPagesUsing": rerenderPagesUsing,
		"renderPreview": func(c *app.Ctx, md string) (contract.PreviewPageResponse, error) {
			out, err := PreviewPage(c, contract.PreviewPageRequest{BodyMd: md})
			return out, asThrown(err)
		},
		"renderPageContent": func(c *app.Ctx, md string) (any, error) {
			set, err := renderPage(c, md)
			return map[string]any{"memberHtml": set["rendered_html_member"], "guestHtml": set["rendered_html_guest"],
				"plainText": set["plain_text"], "headings": set["headings_json"]}, asThrown(err)
		},
		"fillGuestToken":          func(_ *app.Ctx, html, token string) string { return fillGuestToken(html, token) },
		"referencedAttachmentIds": func(_ *app.Ctx, md string) []string { return referencedAttachmentIDs(md) },
		"wikiLinkSlugs":           func(_ *app.Ctx, md string) []string { return wikiLinkSlugs(md) },
	}, "excerptOf") // part of the list query
}
