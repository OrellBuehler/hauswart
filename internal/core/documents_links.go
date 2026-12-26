// Links between documents and the household's things, and the note a document gets about them.
package core

import (
	"context"
	"os"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/row"
)

// documentOwner is what a link's owner is called and where it lives; nil when it does not exist.
func documentOwner(c *app.Ctx, ownerType, id string) (*commentSubject, error) {
	if ownerType == "page" {
		ownerType = "doc_page"
	}
	subject, err := commentSubjectOf(c, ownerType, id)
	switch {
	case app.HasCode(err, contract.ErrorCodeNotFound):
		return nil, nil
	case err != nil:
		return nil, err
	}
	return &subject, nil
}

// documentLinkSummaries is where each of these documents is used, by external id, oldest link first.
func documentLinkSummaries(c *app.Ctx, provider string, externalIDs []int64) (map[int64][]contract.DocumentLinkSummary, error) {
	links, err := db.List[row.DocumentLink](c.DB, "WHERE provider = ? AND external_id IN (?) ORDER BY created_at, id",
		provider, db.In(externalIDs))
	if err != nil {
		return nil, err
	}
	out := map[int64][]contract.DocumentLinkSummary{}
	for _, l := range links {
		owner, err := documentOwner(c, l.OwnerType, l.OwnerID)
		if err != nil {
			return nil, err
		}
		summary := wire[contract.DocumentLinkSummary](l, "LinkID", "OwnerTitle", "OwnerURL")
		summary.LinkID = l.ID
		if owner != nil {
			summary.OwnerTitle, summary.OwnerURL = &owner.Title, &owner.URL
		}
		out[l.ExternalID] = append(out[l.ExternalID], summary)
	}
	return out, nil
}

// documentLinkViews is what one person sees of links: the owner, and what their own account knows of the document. A
// link made with somebody else's account shows its document only when the viewer's account reads it too (and points at
// the same instance); otherwise it is "not shared": no title, no previews.
func documentLinkViews(c *app.Ctx, userID string, links []row.DocumentLink) ([]contract.DocumentLink, error) {
	type account struct {
		baseURL string
		docs    map[int64]row.ExternalDocument
	}
	mine := map[string]*account{}
	var connectionIDs []string
	for _, l := range links {
		if l.ConnectionID != nil {
			connectionIDs = append(connectionIDs, *l.ConnectionID)
		}
	}
	for _, provider := range distinct(mapSlice(links, func(l row.DocumentLink) string { return l.Provider })) {
		conn, err := documentConnection(c, provider, userID)
		if err != nil {
			return nil, err
		}
		if conn == nil {
			continue
		}
		var ids []int64
		for _, l := range links {
			if l.Provider == provider {
				ids = append(ids, l.ExternalID)
			}
		}
		docs, err := cachedDocuments(c, conn.ID, ids)
		if err != nil {
			return nil, err
		}
		mine[provider] = &account{conn.BaseURL, docs}
	}
	connections, err := db.List[row.Connection](c.DB, "WHERE id IN (?)", db.In(distinct(connectionIDs)))
	if err != nil {
		return nil, err
	}
	madeAt := byID(connections, func(conn row.Connection) string { return conn.ID })

	out := make([]contract.DocumentLink, len(links))
	for i, l := range links {
		view := wire[contract.DocumentLink](l, "OwnerTitle", "OwnerURL", "Available", "Document", "ThumbURL", "PreviewURL", "DownloadURL")
		owner, err := documentOwner(c, l.OwnerType, l.OwnerID)
		if err != nil {
			return nil, err
		}
		if owner != nil {
			view.OwnerTitle, view.OwnerURL = &owner.Title, &owner.URL
		}
		if my := mine[l.Provider]; my != nil {
			made, known := madeAt[or(l.ConnectionID, "")]
			doc, cached := my.docs[l.ExternalID]
			if cached && doc.OwnerVisible && (!known || made.BaseURL == my.baseURL) {
				view.Available = true
				view.Document = ptr(wire[contract.DocumentLinkDocument](doc))
				view.ThumbURL = ptr(documentFileURL(l.Provider, l.ExternalID, "thumb"))
				view.PreviewURL = ptr(documentFileURL(l.Provider, l.ExternalID, "preview"))
				view.DownloadURL = ptr(documentFileURL(l.Provider, l.ExternalID, "download"))
			}
		}
		out[i] = view
	}
	return out, nil
}

func ListDocumentLinks(c *app.Ctx, userID string, q contract.ListDocumentLinksQuery) (contract.Page[contract.DocumentLink], error) {
	var out contract.Page[contract.DocumentLink]
	var f db.Filter
	if v := filled(q.OwnerType); v != nil {
		f.Add("owner_type = ?", *v)
	}
	if v := filled(q.OwnerID); v != nil {
		f.Add("owner_id = ?", *v)
	}
	if v := filled(q.Provider); v != nil {
		f.Add("provider = ?", *v)
	}
	if q.ExternalID != nil {
		f.Add("external_id = ?", *q.ExternalID)
	}
	links, err := db.List[row.DocumentLink](c.DB, f.Where()+" ORDER BY created_at DESC, role, id", f.Args...)
	if err != nil {
		return out, err
	}
	page, err := app.Paginate(links, q.Cursor, q.Limit)
	if err != nil {
		return out, err
	}
	out.NextCursor = page.NextCursor
	out.Items, err = documentLinkViews(c, userID, page.Items)
	return out, err
}

// createDocumentLink links a document to something. The person's own account must be able to read the document (404
// otherwise), so nobody can attach a document they have no access to.
func createDocumentLink(ctx context.Context, c *app.Ctx, userID string, in contract.CreateDocumentLinkRequest) (row.DocumentLink, error) {
	var link row.DocumentLink
	owner, err := documentOwner(c, in.OwnerType, in.OwnerID)
	if err != nil {
		return link, err
	}
	if owner == nil {
		return link, app.InvalidField("ownerId", "Owner does not exist")
	}
	s, _, err := readDocument(ctx, c, userID, in.Provider, in.ExternalID)
	if err != nil {
		return link, err
	}
	link, err = db.Insert[row.DocumentLink](c.DB, db.Set{"provider": in.Provider, "external_id": in.ExternalID,
		"connection_id": s.conn.ID, "owner_type": in.OwnerType, "owner_id": in.OwnerID, "role": in.Role, "label": in.Label.V,
		"created_by": userID, "created_at": c.Instant(), "updated_at": c.Instant()})
	if db.IsUnique(err) {
		return link, app.Conflict("This document is already linked there with this role")
	}
	if err != nil {
		return link, err
	}
	return link, afterDocumentLink(c, s, link, owner.URL)
}

// afterDocumentLink: an asset gets its warranty dates from a receipt or warranty document, the other people's caches
// are asked to catch up (they may see the document too), and when the connection asks for it the document gets a note
// with the hauswart link (in the background: the link never fails because the document system is slow).
func afterDocumentLink(c *app.Ctx, s documentSession, link row.DocumentLink, ownerPath string) error {
	if link.OwnerType == "asset" && slices.Contains(warrantyRoles, link.Role) {
		if _, err := ApplyDocumentWarranties(c, &link.OwnerID); err != nil {
			return err
		}
	}
	if err := OnDocumentLinksChanged.Emit(c, struct{}{}); err != nil {
		return err
	}
	if s.config.WriteBackNotes {
		text := documentNote(s.config, ownerPath)
		background("documents.note_failed", func(*app.Ctx) error {
			_, err := s.provider.AddNote(context.Background(), s.conn, link.ExternalID, text)
			return err
		})
	}
	return nil
}

func CreateDocumentLink(ctx context.Context, c *app.Ctx, userID string, in contract.CreateDocumentLinkRequest) (contract.DocumentLink, error) {
	link, err := createDocumentLink(ctx, c, userID, in)
	if err != nil {
		return contract.DocumentLink{}, err
	}
	views, err := documentLinkViews(c, userID, []row.DocumentLink{link})
	if err != nil {
		return contract.DocumentLink{}, err
	}
	return views[0], nil
}

// DocumentLinkOwnerType is what a link's owner is, for the scope that removing it needs.
func DocumentLinkOwnerType(c *app.Ctx, id string) (string, error) {
	link, err := db.Get[row.DocumentLink](c.DB, id)
	if err != nil || link == nil {
		return "", orNotFound(err, "Document link")
	}
	return link.OwnerType, nil
}

func DeleteDocumentLink(c *app.Ctx, id string) error {
	return deleteByID[row.DocumentLink](c, id, "Document link")
}

// The note left on a linked document; German, like the rest of the household's documents.
const documentNotePrefix = "Verknüpft in hauswart:"

// documentNote names an owner's page with the app's public address: the connection's setting, else ORIGIN, else the
// bare path.
func documentNote(config contract.DocumentProviderConfig, path string) string {
	base, ok := netguard.BaseURL(or(config.AppURL, ""))
	if !ok {
		base, _ = netguard.BaseURL(os.Getenv("ORIGIN"))
	}
	return documentNotePrefix + " " + base + path
}
