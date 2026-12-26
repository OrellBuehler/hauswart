// The household's documents live in another system, and every person reads them with their own account: what one person
// does not get there, they do not get here. See .claude/rules/documents.md.
package core

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// maxDocumentHits is the most one live search returns: one page of the provider's list.
const maxDocumentHits = 100

// DocumentConfig is the settings of a document connection; unusable values fall back to the defaults.
func DocumentConfig(config map[string]any) contract.DocumentProviderConfig {
	if raw, err := json.Marshal(config); err == nil {
		out, err := schema.Stored[contract.DocumentProviderConfig](contract.DocumentProviderConfigSchema, raw, "connection settings")
		if err == nil {
			return out
		}
	}
	return contract.DocumentProviderConfig{SharedTagIDs: []int64{}, UploadTagIDs: []int64{}, ShareGroupIDs: []int64{},
		ReceiptTagIDs: []int64{}, ManualTagIDs: []int64{}}
}

// documentConnection is the person's own connection to a document provider; nil when there is none or it is off.
func documentConnection(c *app.Ctx, provider, userID string) (*row.Connection, error) {
	conn, err := ConnectionOf(c, provider, &userID)
	if err != nil || conn == nil || !conn.Enabled {
		return nil, err
	}
	return conn, nil
}

// documentSession is a person's own connection, ready to use.
type documentSession struct {
	conn     ResolvedConnection
	provider DocumentProvider
	config   contract.DocumentProviderConfig
}

// openDocumentSession is a 404 when the person has no connection (or no adapter runs): documents are never read with
// somebody else's account.
func openDocumentSession(c *app.Ctx, provider, userID string) (documentSession, error) {
	var s documentSession
	conn, err := documentConnection(c, provider, userID)
	if err != nil {
		return s, err
	}
	adapter, ok := DocumentProviders.Get(provider)
	if conn == nil || !ok {
		return s, app.NotFound("Connection")
	}
	s.provider = adapter
	if s.conn, err = ResolveConnection(c, *conn); err != nil {
		return s, documentError(err)
	}
	s.config = DocumentConfig(s.conn.Config)
	return s, nil
}

// documentError is what the caller sees of a provider failure: the document is not there, not allowed, or the system
// is not answering.
func documentError(err error) error {
	var failure *IntegrationError
	if !errors.As(err, &failure) {
		return err
	}
	if failure.Code == "not_found" {
		return app.NotFound("Document")
	}
	code := contract.ErrorCodeUpstreamError
	if failure.Code == "forbidden" {
		code = contract.ErrorCodeForbidden
	}
	return app.NewError(code, failure.Message).With(map[string]any{"code": failure.Code})
}

func documentFileURL(provider string, externalID int64, kind string) string {
	return "/api/v1/documents/" + provider + "/" + strconv.FormatInt(externalID, 10) + "/" + kind
}

type document struct {
	provider string
	meta     DocumentMeta
	linked   []contract.DocumentLinkSummary
}

func wireDocument(d document) contract.ExternalDocument {
	out := wire[contract.ExternalDocument](d.meta, "Provider", "LinkedTo", "ThumbURL", "PreviewURL", "DownloadURL")
	out.Provider, out.LinkedTo = d.provider, d.linked
	out.ThumbURL = documentFileURL(d.provider, out.ExternalID, "thumb")
	out.PreviewURL = documentFileURL(d.provider, out.ExternalID, "preview")
	out.DownloadURL = documentFileURL(d.provider, out.ExternalID, "download")
	return out
}

func withDocumentLinks(c *app.Ctx, provider string, metas []DocumentMeta) ([]document, error) {
	links, err := documentLinkSummaries(c, provider, mapSlice(metas, func(m DocumentMeta) int64 { return m.ExternalID }))
	return mapSlice(metas, func(m DocumentMeta) document {
		linked := links[m.ExternalID]
		if linked == nil {
			linked = []contract.DocumentLinkSummary{}
		}
		return document{provider, m, linked}
	}), err
}

func byDocumentDate(a, b DocumentMeta) int {
	return cmp.Or(cmp.Compare(or(b.CreatedDate, ""), or(a.CreatedDate, "")), collate.Compare(a.Title, b.Title),
		cmp.Compare(a.ExternalID, b.ExternalID))
}

// ListDocuments is what the person's own account sees: with a query the provider is asked live, else the synced cache
// is listed. 404 without a connection to any provider.
func ListDocuments(ctx context.Context, c *app.Ctx, userID string, q contract.ListDocumentsQuery) (contract.Page[contract.ExternalDocument], error) {
	var out contract.Page[contract.ExternalDocument]
	var found []document
	connected := false
	for _, provider := range contract.DocumentProviders {
		conn, err := documentConnection(c, provider, userID)
		if err != nil {
			return out, err
		}
		if conn == nil {
			continue
		}
		connected = true
		var metas []DocumentMeta
		if query := filled(q.Q); query != nil {
			s, err := openDocumentSession(c, provider, userID)
			if err != nil {
				return out, err
			}
			metas, err = s.provider.Search(ctx, s.conn, DocumentSearch{Q: *query, TagID: q.Tag, CorrespondentID: q.Correspondent,
				Limit: maxDocumentHits})
			if err != nil {
				return out, documentError(err)
			}
		} else {
			var f db.Filter
			f.Add("connection_id = ? AND owner_visible = 1", conn.ID)
			if q.Tag != nil {
				f.Add("EXISTS (SELECT 1 FROM json_each(tag_ids) WHERE value = ?)", *q.Tag)
			}
			if q.Correspondent != nil {
				f.Add("correspondent_id = ?", *q.Correspondent)
			}
			if metas, err = cachedMetas(c, f.Where(), f.Args...); err != nil {
				return out, err
			}
		}
		documents, err := withDocumentLinks(c, provider, metas)
		if err != nil {
			return out, err
		}
		found = append(found, documents...)
	}
	if !connected {
		return out, app.NotFound("Connection")
	}
	if q.Linked != nil {
		found = slices.DeleteFunc(found, func(d document) bool { return len(d.linked) > 0 != *q.Linked })
	}
	slices.SortStableFunc(found, func(a, b document) int { return byDocumentDate(a.meta, b.meta) })
	return paginate(found, q.Cursor, q.Limit, wireDocument)
}

// GetDocument asks the provider through the person's own connection: a document the account cannot see is a 404 (and
// remembered as not visible), whatever other people's accounts may see.
func GetDocument(ctx context.Context, c *app.Ctx, userID, provider string, externalID int64) (contract.ExternalDocumentDetail, error) {
	var out contract.ExternalDocumentDetail
	s, meta, err := readDocument(ctx, c, userID, provider, externalID)
	if err != nil {
		return out, err
	}
	documents, err := withDocumentLinks(c, provider, []DocumentMeta{meta})
	if err != nil {
		return out, err
	}
	links, err := db.List[row.DocumentLink](c.DB, "WHERE provider = ? AND external_id = ? ORDER BY created_at, id", provider, externalID)
	if err != nil {
		return out, err
	}
	out.ExternalDocument = wireDocument(documents[0])
	out.WebURL = ptr(s.provider.WebURL(s.conn, externalID))
	out.Links, err = documentLinkViews(c, userID, links)
	return out, err
}

// readDocument asks the provider for one document and keeps what the person's account saw.
func readDocument(ctx context.Context, c *app.Ctx, userID, provider string, externalID int64) (documentSession, DocumentMeta, error) {
	s, err := openDocumentSession(c, provider, userID)
	if err != nil {
		return s, DocumentMeta{}, err
	}
	meta, err := s.provider.Get(ctx, s.conn, externalID)
	if err != nil {
		return s, DocumentMeta{}, documentError(err)
	}
	if meta == nil {
		if err := MarkDocumentsInvisible(c, s.conn.ID, provider, []int64{externalID}); err != nil {
			return s, DocumentMeta{}, err
		}
		return s, DocumentMeta{}, app.NotFound("Document")
	}
	return s, *meta, UpsertDocuments(c, s.conn.ID, provider, []DocumentMeta{*meta})
}

// OpenDocumentFile opens a file of a document through the person's own connection. The caller closes its body; kind is
// preview, thumb or download.
func OpenDocumentFile(ctx context.Context, c *app.Ctx, userID, provider string, externalID int64, kind string, original bool) (*DocumentFile, error) {
	s, err := openDocumentSession(c, provider, userID)
	if err != nil {
		return nil, err
	}
	file, err := s.provider.OpenFile(ctx, s.conn, externalID, kind, original)
	return file, documentError(err)
}
