package mcp

import (
	"errors"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func pageSlug() kind {
	return str().desc("Page slug, from list_pages or search (the part after /docs/)")
}

func pageRow(p contract.DocPageSummary) row {
	return row{
		{"slug", p.Slug},
		{"title", p.Title},
		{"section", p.Section},
		{"pinned", flag(p.Pinned)},
		{"guestVisible", flag(p.GuestVisible)},
		{"archived", flag(p.ArchivedAt != nil)},
		{"rev", p.Rev},
		{"excerpt", p.Excerpt},
		{"updatedBy", p.UpdatedByName},
		{"updated", p.UpdatedAt.ISO()[:10]},
	}
}

func pageDetail(p contract.DocPage) row {
	return row{{"id", p.ID}}.with(pageRow(p.DocPageSummary)...).with(
		entry{"assetId", p.AssetID},
		entry{"roomId", p.RoomID},
		entry{"bodyMd", p.BodyMd},
		entry{"headings", rows(p.Headings, func(h contract.Heading) string { return strings.Repeat("#", int(h.Level)) + " " + h.Text })},
		entry{"backlinks", rows(p.Backlinks, func(b contract.PageBacklink) row { return row{{"slug", b.Slug}, {"title", b.Title}} })},
		entry{"commentCount", count(p.CommentCount)},
	)
}

func revisionRow(r contract.PageRevisionSummary) row {
	return row{{"rev", r.Rev}, {"title", r.Title}, {"bytes", r.Size}, {"by", r.UserName}, {"saved", r.CreatedAt.ISO()[:10]}}
}

var search = &tool{
	name:        "search",
	title:       "Search everything",
	description: "Search documentation pages, assets, rooms, tasks, defects, contacts, spare parts, care hints, insurance policies, appointments, cost entries (newest first), recurring costs and budgets, best match first. Words are also found inside longer ones and, when they are nowhere, with a typo; case and accents are ignored. type restricts the kind of result. Read a page with get_page (its slug is in the hit), defects, contacts and assets with their get_* tool. Archived documents that are already linked to something are found by title (type document, from the token user's own document system; its documentId is in the hit, the url is the first thing it is linked to): read one with get_document, and look for unlinked ones with search_documents. Phone numbers, e-mail and addresses of contacts and secret blocks of pages are never searched.",
	mode:        reading,
	input: fields{
		{"q", str().trim().desc("Words to look for")},
		{"type", enum(contract.SearchHitTypes...).opt()},
		{"limit", integer().def(20)},
	},
	run: handle(func(s *session, in struct {
		Q     string  `json:"q"`
		Type  *string `json:"type"`
		Limit int64   `json:"limit"`
	}) (result, error) {
		found, err := get(s, contract.OpSearch, query{"q": in.Q, "type": in.Type, "limit": in.Limit, "costs": "true"})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(found.Items), "hit") + " for \"" + in.Q + "\".",
			data: row{{"hits", rows(found.Items, func(hit contract.SearchHit) row {
				var slug, document, amount, date any
				if hit.Cost != nil {
					amount, date = money(hit.Cost.AmountMinor, hit.Cost.Currency), hit.Cost.Date
				}
				if hit.Type == "page" {
					slug = strings.TrimPrefix(hit.URL, "/docs/")
				}
				if hit.Type == "document" {
					if parts := strings.Split(hit.ID, ":"); len(parts) > 1 {
						if n, err := strconv.ParseInt(parts[1], 10, 64); err == nil {
							document = n
						}
					}
				}
				return row{{"type", hit.Type}, {"id", hit.ID}, {"title", hit.Title}, {"snippet", hit.Snippet},
					{"amount", amount}, {"date", date}, {"slug", slug},
					{"documentId", document}, {"url", hit.URL}}
			})}},
		}, nil
	}),
}

var listPages = &tool{
	name:        "list_pages",
	title:       "List documentation pages",
	description: "The household's documentation pages (manuals, how-tos, rules, emergency information), pinned first. Filter by section (general, device, room, emergency, rules, howto), asset or room (id or name) the page belongs to, pinned, or q (full-text search, best match first). Archived pages are hidden unless includeArchived. Returns slug, title, rev and a short excerpt; read a page with get_page.",
	mode:        reading,
	input: fields{
		{"q", str().trim().opt()},
		{"section", enum(contract.DocSections...).opt()},
		{"asset", str().desc("Asset id or name").opt()},
		{"room", str().desc("Room id, slug or name").opt()},
		{"pinned", boolean().opt()},
		{"includeArchived", boolean().def(false)},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Q               *string `json:"q"`
		Section         *string `json:"section"`
		Asset           string  `json:"asset"`
		Room            string  `json:"room"`
		Pinned          *bool   `json:"pinned"`
		IncludeArchived bool    `json:"includeArchived"`
		Limit           int64   `json:"limit"`
		Cursor          *string `json:"cursor"`
	}) (result, error) {
		q := query{"q": in.Q, "section": in.Section, "pinned": in.Pinned, "cursor": in.Cursor, "limit": in.Limit}
		if in.Asset != "" {
			asset, err := s.resolveAsset(in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"] = asset.ID
		}
		if in.Room != "" {
			room, err := s.resolveRoom(in.Room)
			if err != nil {
				return result{}, err
			}
			q["roomId"] = room.ID
		}
		if in.IncludeArchived {
			q["includeArchived"] = "true"
		}
		page, err := get(s, contract.OpPagesList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "page") + "." + moreHint(page.NextCursor),
			data:    row{{"pages", rows(page.Items, pageRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var getPage = &tool{
	name:        "get_page",
	title:       "Read a documentation page",
	description: "One page with its markdown source, `rev` (pass it to update_page), headings, backlinks and attached files (names only). history: true lists its saved revisions instead (the last 50, no text), revision: n reads the text of one of them. The markdown is what members see: it includes secret blocks (`:::secret ... :::`), which only the guest link hides, so do not repeat them where they do not belong. `[[slug]]` links to another page, `attachment:<id>` embeds an attached file.",
	mode:        reading,
	input: fields{
		{"slug", pageSlug()},
		{"history", boolean().opt()},
		{"revision", integer().opt()},
	},
	run: handle(func(s *session, in struct {
		Slug     string `json:"slug"`
		History  bool   `json:"history"`
		Revision *int64 `json:"revision"`
	}) (result, error) {
		if in.Revision != nil {
			r, err := get(s, contract.OpPageRevisionsGet, nil, in.Slug, strconv.FormatInt(*in.Revision, 10))
			if err != nil {
				return result{}, err
			}
			return result{
				summary: r.Title + ", rev " + strconv.FormatInt(r.Rev, 10) + " of " + r.CreatedAt.ISO()[:10] + ".",
				data:    revisionRow(r.PageRevisionSummary).with(entry{"bodyMd", r.BodyMd}),
			}, nil
		}
		if in.History {
			history, err := get(s, contract.OpPageRevisionsList, nil, in.Slug)
			if err != nil {
				return result{}, err
			}
			return result{
				summary: plural(len(history.Items), "revision") + " of " + in.Slug + ".",
				data:    row{{"revisions", rows(history.Items, revisionRow)}},
			}, nil
		}
		page, err := get(s, contract.OpPagesGet, nil, in.Slug)
		if err != nil {
			return result{}, err
		}
		attachments, err := s.attachmentRows("page", page.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: page.Title + " (rev " + strconv.FormatInt(page.Rev, 10) + ", " + page.Section + ").",
			data:    pageDetail(page).with(entry{"attachments", attachments}),
		}, nil
	}),
}

// pageFields are the fields of a page that may be left out, in the order they are listed.
func pageFields() (bodyMd, section, asset, room, pinned, guestVisible kind) {
	return str().desc("Markdown. [[slug]] links to a page, attachment:<id> to an attached file, :::secret blocks are hidden from guests"),
		enum(contract.DocSections...),
		str().desc("Asset id or name the page is about"),
		str().desc("Room id, slug or name the page is about"),
		boolean(),
		boolean().desc("Shown on the guest link")
}

type pageInput struct {
	Title        *string            `json:"title,omitzero"`
	BodyMd       *string            `json:"bodyMd,omitzero"`
	Section      *string            `json:"section,omitzero"`
	Asset        schema.Opt[string] `json:"asset,omitzero"`
	Room         schema.Opt[string] `json:"room,omitzero"`
	Pinned       *bool              `json:"pinned,omitzero"`
	GuestVisible *bool              `json:"guestVisible,omitzero"`
	Archived     *bool              `json:"archived,omitzero"`
}

// body is the fields as the API takes them: asset and room resolved to their ids, null to clear them.
func (in pageInput) body(s *session) (body, error) {
	b, err := bodyOf(in, "asset", "room")
	if err != nil {
		return nil, err
	}
	asset, err := idOfNamed(in.Asset, s.assetID)
	if err != nil {
		return nil, err
	}
	room, err := idOfNamed(in.Room, s.roomID)
	if err != nil {
		return nil, err
	}
	return b.set("assetId", asset).set("roomId", room), nil
}

var createPage = &tool{
	name:        "create_page",
	title:       "Create a documentation page",
	description: "Adds a documentation page. title is required; the slug (its address) is derived from it. section defaults to general. bodyMd is markdown: [[slug]] links to another page, :::secret ... ::: marks text that guests never see (Wi-Fi passwords, door codes). guestVisible shows the page on the guest link (secret blocks stay hidden). Needs the docs:write scope.",
	mode:        creating,
	scopes:      []string{"docs:write"},
	input: func() fields {
		bodyMd, section, asset, room, pinned, guestVisible := pageFields()
		return fields{
			{"title", str().trim()},
			{"bodyMd", bodyMd.opt()},
			{"section", section.opt()},
			{"asset", asset.opt()},
			{"room", room.opt()},
			{"pinned", pinned.opt()},
			{"guestVisible", guestVisible.opt()},
		}
	}(),
	run: handle(func(s *session, in pageInput) (result, error) {
		b, err := in.body(s)
		if err != nil {
			return result{}, err
		}
		page, err := send(s, contract.OpPagesCreate, b)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Created page \"" + page.Title + "\" at /docs/" + page.Slug + " (rev " + strconv.FormatInt(page.Rev, 10) + ").",
			data:    pageDetail(page),
		}, nil
	}),
}

var updatePage = &tool{
	name:        "update_page",
	title:       "Update a documentation page",
	description: "Changes a page; only the fields you pass change (title, bodyMd as the complete new text, section, asset, room, pinned, guestVisible, archived). rev must be the `rev` you got from get_page: if someone saved in the meantime nothing is overwritten and the call fails with a conflict naming the current rev, so read the page again and redo the change. Every save keeps the previous text as a revision. null clears asset or room. Needs the docs:write scope.",
	mode:        updating,
	scopes:      []string{"docs:write"},
	input: func() fields {
		bodyMd, section, asset, room, pinned, guestVisible := pageFields()
		return fields{
			{"slug", pageSlug()},
			{"rev", safeInt().min(1).desc("The rev of the page you read, from get_page")},
			{"title", str().trim().opt()},
			{"bodyMd", bodyMd.opt()},
			{"section", section.opt()},
			{"asset", asset.orNull().opt()},
			{"room", room.orNull().opt()},
			{"pinned", pinned.opt()},
			{"guestVisible", guestVisible.opt()},
			{"archived", boolean().opt()},
		}
	}(),
	run: handle(func(s *session, in struct {
		pageInput
		Slug string `json:"slug,omitzero"`
		Rev  int64  `json:"rev,omitzero"`
	}) (result, error) {
		b, err := in.body(s)
		if err != nil {
			return result{}, err
		}
		var changed []string
		for _, name := range []string{"title", "bodyMd", "section", "pinned", "guestVisible", "archived", "assetId", "roomId"} {
			if _, ok := b[name]; ok {
				changed = append(changed, name)
			}
		}
		if len(changed) == 0 {
			return result{}, invalid("Pass at least one field to change.")
		}
		b["rev"] = in.Rev
		page, err := send(s, contract.OpPagesUpdate, b, in.Slug)
		if err != nil {
			var e *apiError
			if errors.As(err, &e) && e.code == contract.ErrorCodeConflict {
				if d, ok := e.details.(*schema.Obj); ok {
					if current, ok := d.Get("currentRev").(float64); ok {
						return result{}, refuse(contract.ErrorCodeConflict,
							"The page was changed since rev %d; it is now rev %s. Read it again with get_page and redo the change.", in.Rev, schema.Number(current))
					}
				}
			}
			return result{}, err
		}
		return result{
			summary: "Updated \"" + page.Title + "\" (" + strings.Join(changed, ", ") + "); now rev " + strconv.FormatInt(page.Rev, 10) + ".",
			data:    pageDetail(page),
		}, nil
	}),
}

var restorePageRevision = &tool{
	name:        "restore_page_revision",
	title:       "Restore an earlier revision of a page",
	description: "Makes an earlier revision of a page (get_page with history: true) the current one. It is saved as a new revision, so nothing is lost.",
	mode:        updating,
	scopes:      []string{"docs:write"},
	input:       fields{{"slug", pageSlug()}, {"revision", integer()}},
	run: handle(func(s *session, in struct {
		Slug     string `json:"slug"`
		Revision int64  `json:"revision"`
	}) (result, error) {
		revision := strconv.FormatInt(in.Revision, 10)
		page, err := get(s, contract.OpPageRevisionsRestore, nil, in.Slug, revision)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Restored rev " + revision + " of \"" + page.Title + "\"; now rev " + strconv.FormatInt(page.Rev, 10) + ".",
			data:    pageDetail(page),
		}, nil
	}),
}
