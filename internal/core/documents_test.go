package core

import (
	"encoding/json/v2"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// recordedDocumentMeta is a document as TypeScript spells it.
type recordedDocumentMeta struct {
	ExternalID            int64    `json:"externalId"`
	Title                 string   `json:"title"`
	CreatedDate           *string  `json:"createdDate"`
	ModifiedAt            *string  `json:"modifiedAt"`
	CorrespondentID       *int64   `json:"correspondentId"`
	CorrespondentName     *string  `json:"correspondentName"`
	TagIDs                []int64  `json:"tagIds"`
	TagNames              []string `json:"tagNames"`
	MimeType              *string  `json:"mimeType"`
	PageCount             *int64   `json:"pageCount"`
	NoteCount             int64    `json:"noteCount"`
	WarrantyUntil         *string  `json:"warrantyUntil"`
	WarrantyExtendedUntil *string  `json:"warrantyExtendedUntil"`
}

type recordedDocumentLink struct {
	ID           string  `json:"id"`
	Provider     string  `json:"provider"`
	ExternalID   int64   `json:"externalId"`
	ConnectionID *string `json:"connectionId"`
	OwnerType    string  `json:"ownerType"`
	OwnerID      string  `json:"ownerId"`
	Role         string  `json:"role"`
	Label        *string `json:"label"`
	CreatedBy    *string `json:"createdBy"`
}

// linkViewShape is a link the way the service of TypeScript answers it.
func linkViewShape(views []contract.DocumentLink) []map[string]any {
	return mapSlice(views, func(v contract.DocumentLink) map[string]any {
		var owner any
		if v.OwnerTitle != nil {
			owner = map[string]any{"title": v.OwnerTitle, "url": v.OwnerURL}
		}
		return map[string]any{"link": v, "owner": owner, "available": v.Available, "document": v.Document}
	})
}

func TestDocumentsAgainstTypeScript(t *testing.T) {
	t.Setenv("NODE_ENV", "test")
	t.Setenv("ORIGIN", "https://origin.example.org")
	// Pushing needs an adapter to be there; what would call it runs after the commit, which a replay does not do.
	defer DocumentProviders.Register("paperless", struct{ DocumentProvider }{})()

	golden.ReplayDB(t, "testdata/documents.json.gz", map[string]any{
		"applyDocumentWarranties": func(c *app.Ctx, options struct {
			AssetID *string `json:"assetId"`
		}) ([]string, error) {
			return ApplyDocumentWarranties(c, options.AssetID)
		},
		"assetSuggestions": func(c *app.Ctx, userID string) ([]map[string]any, error) {
			out, err := SuggestDocuments(c, userID, "asset")
			return mapSlice(out.Items, func(s contract.DocumentSuggestion) map[string]any {
				return map[string]any{"provider": s.Provider, "meta": map[string]any{"externalId": s.ExternalID, "title": s.Title,
					"createdDate": s.CreatedDate, "correspondentName": s.CorrespondentName, "warrantyUntil": s.WarrantyUntil,
					"warrantyExtendedUntil": s.WarrantyExtendedUntil}}
			}), err
		},
		"contactSuggestions": func(c *app.Ctx, userID string) ([]contract.DocumentSuggestion, error) {
			out, err := SuggestDocuments(c, userID, "contact")
			return out.Items, err
		},
		"cachedByIds": cachedDocuments,
		"deleteLink":  DeleteDocumentLink,
		"getLink": func(c *app.Ctx, id string) (any, error) {
			ownerType, err := DocumentLinkOwnerType(c, id)
			return map[string]any{"ownerType": ownerType}, err
		},
		"getUpload": GetDocumentUpload,
		"linkNoteText": func(_ *app.Ctx, config map[string]any, path string) (string, error) {
			return documentNote(DocumentConfig(config), path), nil
		},
		"linkSummaries": documentLinkSummaries,
		"linkViews": func(c *app.Ctx, userID string, links []recordedDocumentLink) ([]map[string]any, error) {
			views, err := documentLinkViews(c, userID, mapSlice(links, func(l recordedDocumentLink) row.DocumentLink {
				return wire[row.DocumentLink](l, "CreatedAt", "UpdatedAt")
			}))
			return linkViewShape(views), err
		},
		"listLinks": func(c *app.Ctx, userID string, q contract.ListDocumentLinksQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			out, err := ListDocumentLinks(c, userID, q)
			return map[string]any{"items": linkViewShape(out.Items), "nextCursor": out.NextCursor}, err
		},
		"markInvisible":        MarkDocumentsInvisible,
		"pruneFinishedUploads": PruneFinishedUploads,
		"resumeUploads":        ResumeUploads,
		"searchLinkedDocuments": func(c *app.Ctx, userID, text string, limit int64, similar bool) ([]contract.SearchHit, error) {
			return searchLinkedDocuments(c, userID, text, limit, similar)
		},
		"startPush": PushAttachment,
		"toMeta": func(_ *app.Ctx, r map[string]any) (DocumentMeta, error) {
			custom, err := json.Marshal(r["customFieldsJson"])
			if err != nil {
				return DocumentMeta{}, err
			}
			delete(r, "customFieldsJson")
			var meta recordedDocumentMeta
			text, err := json.Marshal(r)
			if err == nil {
				err = json.Unmarshal(text, &meta)
			}
			if err != nil {
				return DocumentMeta{}, err
			}
			return documentMeta(row.ExternalDocument{ExternalID: meta.ExternalID, Title: meta.Title, CreatedDate: meta.CreatedDate,
				ModifiedAt: meta.ModifiedAt, CorrespondentID: meta.CorrespondentID, CorrespondentName: meta.CorrespondentName,
				TagIDs: meta.TagIDs, TagNames: meta.TagNames, MimeType: meta.MimeType, PageCount: meta.PageCount,
				NoteCount: meta.NoteCount, CustomFields: custom})
		},
		"upsertDocuments": func(c *app.Ctx, connectionID, provider string, metas []recordedDocumentMeta) error {
			return UpsertDocuments(c, connectionID, provider, mapSlice(metas, func(m recordedDocumentMeta) DocumentMeta { return DocumentMeta(m) }))
		},
	},
		// createLink asks the provider first; correspondentRef, findLinkByKey and linksOfDocument are a line of the
		// functions that use them.
		"createLink", "correspondentRef", "findLinkByKey", "linksOfDocument")
}
