package mcp

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

var documentProvider = contract.DocumentProviders[0]

const (
	noSystem   = "The token's user has not connected a document system (Settings > Integrations), or it is switched off. Documents are read with each person's own account."
	notVisible = "No such document: it does not exist, or the token user's account in the document system may not see it."
)

func documentID() kind {
	return safeInt().positive().desc("The document's id in the document system (`id` from search_documents)")
}

func ownerType() kind {
	return enum(contract.DocumentLinkOwnerTypes...).desc("What the document is linked to: asset, room, page, task, defect, service_log, part, contact, cost or insurance_policy")
}

func owner() kind {
	return str().desc("Its id. For an asset, room, part, contact or insurance policy the name works too (a policy also by its policy number), for a page its slug")
}

// resolveOwner is the id of the thing a document is linked to; names are accepted where the API can search them.
func (s *session) resolveOwner(ownerType, ref string) (string, error) {
	switch ownerType {
	case "asset":
		asset, err := s.resolveAsset(ref)
		return asset.ID, err
	case "room":
		room, err := s.resolveRoom(ref)
		return room.ID, err
	case "part":
		part, err := s.resolvePart(ref)
		return part.ID, err
	case "contact":
		contact, err := s.resolveContact(ref)
		return contact.ID, err
	case "insurance_policy":
		policy, err := s.resolvePolicy(ref)
		return policy.ID, err
	case "page":
		page, err := get(s, contract.OpPagesGet, nil, ref)
		return page.ID, err
	}
	return ref, nil
}

var digits = regexp.MustCompile(`^\d+$`)

type namedItem struct {
	id   int64
	name string
}

// resolveNamed is the id of a tag or correspondent of the document system, given as its name (or its number).
func (s *session) resolveNamed(what, ref string) (int64, error) {
	q := query{"q": ref}
	var items []namedItem
	if what == "tag" {
		found, err := get(s, contract.OpIntegrationsTags, q, documentProvider)
		if err != nil {
			return 0, err
		}
		for _, t := range found.Items {
			items = append(items, namedItem{t.ID, t.Name})
		}
	} else {
		found, err := get(s, contract.OpIntegrationsCorrespondents, q, documentProvider)
		if err != nil {
			return 0, err
		}
		for _, c := range found.Items {
			items = append(items, namedItem{c.ID, c.Name})
		}
	}
	var hits []namedItem
	for _, item := range items {
		if sameLower(item.name, ref) {
			hits = append(hits, item)
		}
	}
	if len(hits) == 0 {
		hits = items
	}
	switch {
	case len(hits) == 1:
		return hits[0].id, nil
	case len(hits) > 1:
		candidates := rows(hits, func(n namedItem) string { return fmt.Sprintf("%s (%d)", n.name, n.id) })
		return 0, invalid("%s \"%s\" is ambiguous; use the id. Candidates: %s", what, ref, strings.Join(candidates, ", "))
	}
	if digits.MatchString(ref) {
		return strconv.ParseInt(ref, 10, 64)
	}
	return 0, notFound("No %s named \"%s\".", what, ref)
}

// withSystem says which of the two a 404 from the document endpoints means: no connection, or a document
// the user's account cannot see.
func withSystem(err error) error {
	var e *apiError
	if errors.As(err, &e) && e.code == contract.ErrorCodeNotFound {
		switch lower := strings.ToLower(e.message); {
		case strings.HasPrefix(lower, "document "):
			return notFound("%s", notVisible)
		case strings.HasPrefix(lower, "connection "):
			return notFound("%s", noSystem)
		}
	}
	return err
}

func documentRow(d contract.ExternalDocument) row {
	var tags, usedIn any
	if len(d.TagNames) > 0 {
		tags = d.TagNames
	}
	if len(d.LinkedTo) > 0 {
		usedIn = rows(d.LinkedTo, func(l contract.DocumentLinkSummary) row {
			return row{{"linkId", l.LinkID}, {"type", l.OwnerType}, {"id", l.OwnerID}, {"title", l.OwnerTitle}, {"url", l.OwnerURL}, {"role", l.Role}}
		})
	}
	var notes any
	if d.NoteCount > 0 {
		notes = d.NoteCount
	}
	return row{
		{"id", d.ExternalID},
		{"title", d.Title},
		{"date", d.CreatedDate},
		{"correspondent", d.CorrespondentName},
		{"tags", tags},
		{"pages", d.PageCount},
		{"notes", notes},
		{"warrantyUntil", d.WarrantyUntil},
		{"warrantyExtendedUntil", d.WarrantyExtendedUntil},
		{"usedIn", usedIn},
	}
}

func linkRow(l contract.DocumentLink) row {
	var document contract.DocumentLinkDocument
	var title any
	if l.Document != nil {
		document, title = *l.Document, l.Document.Title
	}
	return row{
		{"id", l.ID},
		{"documentId", l.ExternalID},
		{"title", title},
		{"notShared", flag(!l.Available)},
		{"date", document.CreatedDate},
		{"correspondent", document.CorrespondentName},
		{"pages", document.PageCount},
		{"role", l.Role},
		{"label", l.Label},
		{"ownerType", l.OwnerType},
		{"ownerId", l.OwnerID},
		{"ownerTitle", l.OwnerTitle},
		{"ownerUrl", l.OwnerURL},
	}
}

var searchDocuments = &tool{
	name:        "search_documents",
	title:       "Search archived documents",
	description: "Invoices, receipts, manuals and letters in the token user's own document system (Paperless-ngx); everybody reads with their own account, so another person's private documents never show. With q the title and the text of the documents are searched live (at most 100 hits); without it the household's synced documents are listed, newest first. Filter by tag or correspondent (name or id) and by linked: true (used somewhere in hauswart) or false (not linked yet). Each document says where hauswart uses it (usedIn). Link one with link_document, read one with get_document. The search tool also finds documents that are already linked, by title.",
	mode:        reading,
	input: fields{
		{"q", str().trim().opt().desc("Words in the title or the text of the document")},
		{"tag", str().trim().opt().desc("Tag name or id")},
		{"correspondent", str().trim().opt().desc("Correspondent name or id")},
		{"linked", boolean().opt()},
		{"limit", integer().def(25)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Q             *string `json:"q"`
		Tag           string  `json:"tag"`
		Correspondent string  `json:"correspondent"`
		Linked        *bool   `json:"linked"`
		Limit         int64   `json:"limit"`
		Cursor        *string `json:"cursor"`
	}) (result, error) {
		q := query{"q": in.Q, "linked": in.Linked, "cursor": in.Cursor, "limit": in.Limit}
		for _, filter := range []struct{ name, ref string }{{"tag", in.Tag}, {"correspondent", in.Correspondent}} {
			if filter.ref != "" {
				id, err := s.resolveNamed(filter.name, filter.ref)
				if err != nil {
					return result{}, withSystem(err)
				}
				q[filter.name] = id
			}
		}
		page, err := get(s, contract.OpDocumentsList, q)
		if err != nil {
			return result{}, withSystem(err)
		}
		return result{
			summary: plural(len(page.Items), "document") + "." + moreHint(page.NextCursor),
			data:    row{{"documents", rows(page.Items, documentRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var getDocument = &tool{
	name:        "get_document",
	title:       "Get an archived document",
	description: "One document of the token user's document system: title, date, correspondent, tags, pages, number of notes, warranty dates, the address of the document in the document system (webUrl) and every place hauswart links it to (links, with the link id unlink_document needs). Asked live with the user's own account: a document that account cannot see is not_found. The file itself is not transferred.",
	mode:        reading,
	input:       fields{{"documentId", documentID()}},
	run: handle(func(s *session, in struct {
		DocumentID int64 `json:"documentId"`
	}) (result, error) {
		doc, err := get(s, contract.OpDocumentsGet, nil, documentProvider, strconv.FormatInt(in.DocumentID, 10))
		if err != nil {
			return result{}, withSystem(err)
		}
		summary := doc.Title
		if c := doc.CorrespondentName; c != nil && *c != "" {
			summary += ", " + *c
		}
		return result{
			summary: summary + ".",
			data:    documentRow(doc.ExternalDocument).with(entry{"webUrl", doc.WebURL}, entry{"links", rows(doc.Links, linkRow)}),
		}, nil
	}),
}

var listDocumentLinks = &tool{
	name:        "list_document_links",
	title:       "List document links",
	description: "The links between archived documents and things in hauswart. Pass ownerType and owner to see the documents of one asset, room, page, task, defect, service log entry, part, contact, cost entry or insurance policy (manuals, receipts, invoices, correspondence, policies), or documentId to see where one document is used. Without any of them all links are listed, newest first. A document the token user's own account cannot read shows as notShared, without a title. Each link has the role (manual, receipt, warranty, datasheet, correspondence, invoice, policy, registration, other) and an optional label.",
	mode:        reading,
	input: fields{
		{"ownerType", ownerType().opt()},
		{"owner", owner().opt()},
		{"documentId", documentID().opt()},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		OwnerType  *string `json:"ownerType"`
		Owner      *string `json:"owner"`
		DocumentID *int64  `json:"documentId"`
		Limit      int64   `json:"limit"`
		Cursor     *string `json:"cursor"`
	}) (result, error) {
		if (in.OwnerType == nil) != (in.Owner == nil) {
			return result{}, invalid("Pass ownerType and owner together.")
		}
		q := query{"ownerType": in.OwnerType, "cursor": in.Cursor, "limit": in.Limit}
		if in.Owner != nil && *in.Owner != "" {
			id, err := s.resolveOwner(*in.OwnerType, *in.Owner)
			if err != nil {
				return result{}, err
			}
			q["ownerId"] = id
		}
		if in.DocumentID != nil {
			q["provider"], q["externalId"] = documentProvider, *in.DocumentID
		}
		page, err := get(s, contract.OpDocumentLinksList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "link") + "." + moreHint(page.NextCursor),
			data:    row{{"links", rows(page.Items, linkRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var linkDocument = &tool{
	name:        "link_document",
	title:       "Link a document",
	description: "Links an archived document to an asset, room, page, task, defect, service log entry, part, contact or cost entry, so it shows up there (the document itself stays where it is). role says what it is for: manual, receipt, warranty, datasheet, correspondence, invoice or other (default). A receipt or warranty document on an asset fills the asset's warranty dates when they are empty or came from a document. The token user's own account must be able to read the document (find the id with search_documents); linking the same document to the same thing with the same role twice is a conflict. Linking to a documentation page also needs the docs:write scope.",
	mode:        creating,
	input: fields{
		{"documentId", documentID()},
		{"ownerType", ownerType()},
		{"owner", owner()},
		{"role", enum(contract.DocumentLinkRoles...).def("other")},
		{"label", str().trim().opt().desc(`A short note, for example "page 3" or "till receipt"`)},
	},
	run: handle(func(s *session, in struct {
		DocumentID int64   `json:"documentId"`
		OwnerType  string  `json:"ownerType"`
		Owner      string  `json:"owner"`
		Role       string  `json:"role"`
		Label      *string `json:"label"`
	}) (result, error) {
		ownerID, err := s.resolveOwner(in.OwnerType, in.Owner)
		if err != nil {
			return result{}, err
		}
		b := body{"provider": documentProvider, "externalId": in.DocumentID, "ownerType": in.OwnerType, "ownerId": ownerID, "role": in.Role}
		link, err := send(s, contract.OpDocumentLinksCreate, b.set("label", in.Label))
		if err != nil {
			return result{}, withSystem(err)
		}
		title := "document " + strconv.FormatInt(link.ExternalID, 10)
		if link.Document != nil {
			title = link.Document.Title
		}
		return result{
			summary: fmt.Sprintf("Linked \"%s\" to %s \"%s\" as %s.",
				title, strings.Replace(link.OwnerType, "_", " ", 1), or(link.OwnerTitle, link.OwnerID), link.Role),
			data: linkRow(link),
		}, nil
	}),
}

var unlinkDocument = &tool{
	name:        "unlink_document",
	title:       "Remove a document link",
	description: "Removes one link between a document and a thing in hauswart (the id comes from list_document_links or get_document). Only the link goes: the document stays in the document system, and an asset keeps the warranty dates it took from it. Linking to a documentation page needs docs:write to undo as well.",
	mode:        undoing,
	input:       fields{{"linkId", str().desc("The link's `id`")}},
	run: handle(func(s *session, in struct {
		LinkID string `json:"linkId"`
	}) (result, error) {
		if _, err := get(s, contract.OpDocumentLinksDelete, nil, in.LinkID); err != nil {
			return result{}, err
		}
		return result{summary: "Link removed.", data: row{{"removed", in.LinkID}}}, nil
	}),
}
