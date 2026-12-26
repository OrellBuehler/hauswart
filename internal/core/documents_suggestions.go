// What the cache offers beyond the lists: suggestions for the inventory and the contacts, and the linked titles the
// search finds.
package core

import (
	"cmp"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// correspondentSource is `contacts.external_source` of contacts that stand for a correspondent of a document system.
// Their reference is `<provider>:<correspondentId>`, not scoped to a connection: contacts belong to the household, and
// two people who connect the same system must not get two contacts for one correspondent.
const correspondentSource = "document_correspondent"

// ownDocumentConnections is the person's connections by provider; 404 when there is none.
func ownDocumentConnections(c *app.Ctx, userID string) ([]row.Connection, error) {
	var out []row.Connection
	for _, provider := range contract.DocumentProviders {
		conn, err := documentConnection(c, provider, userID)
		if err != nil {
			return nil, err
		}
		if conn != nil {
			out = append(out, *conn)
		}
	}
	if len(out) == 0 {
		return nil, app.NotFound("Connection")
	}
	return out, nil
}

// SuggestDocuments is what the person's own synced documents suggest: with kind `asset` the receipts that carry a
// warranty date and are linked to no asset, else the correspondents that no contact stands for yet.
func SuggestDocuments(c *app.Ctx, userID, kind string) (contract.DocumentSuggestionsResponse, error) {
	out := contract.DocumentSuggestionsResponse{Items: []contract.DocumentSuggestion{}}
	connections, err := ownDocumentConnections(c, userID)
	if err != nil {
		return out, err
	}
	if kind == "asset" {
		out.Items, err = assetSuggestions(c, connections)
	} else {
		out.Items, err = contactSuggestions(c, connections)
	}
	return out, err
}

func assetSuggestions(c *app.Ctx, connections []row.Connection) ([]contract.DocumentSuggestion, error) {
	type found struct {
		provider string
		meta     DocumentMeta
	}
	var all []found
	for _, conn := range connections {
		config, err := connectionConfig(conn)
		if err != nil {
			return nil, err
		}
		receiptTags := DocumentConfig(config).ReceiptTagIDs
		if len(receiptTags) == 0 {
			continue
		}
		metas, err := cachedMetas(c, "WHERE connection_id = ? AND owner_visible = 1 AND external_id NOT IN"+
			" (SELECT external_id FROM document_links WHERE provider = ? AND owner_type = 'asset')", conn.ID, conn.Kind)
		if err != nil {
			return nil, err
		}
		for _, m := range metas {
			receipt := slices.ContainsFunc(m.TagIDs, func(tag int64) bool { return slices.Contains(receiptTags, tag) })
			if receipt && (filled(m.WarrantyUntil) != nil || filled(m.WarrantyExtendedUntil) != nil) {
				all = append(all, found{conn.Kind, m})
			}
		}
	}
	slices.SortStableFunc(all, func(a, b found) int { return byDocumentDate(a.meta, b.meta) })
	out := make([]contract.DocumentSuggestion, len(all))
	for i, f := range all {
		m := f.meta
		out[i] = contract.DocumentSuggestion{Kind: "asset", Provider: f.provider, ExternalID: &m.ExternalID, Title: &m.Title,
			CreatedDate: schema.Maybe(m.CreatedDate), CorrespondentName: schema.Maybe(m.CorrespondentName), WarrantyUntil: schema.Maybe(m.WarrantyUntil),
			WarrantyExtendedUntil: schema.Maybe(m.WarrantyExtendedUntil)}
	}
	return out, nil
}

func contactSuggestions(c *app.Ctx, connections []row.Connection) ([]contract.DocumentSuggestion, error) {
	refs, err := db.Query[*string](c.DB, "SELECT external_ref FROM contacts WHERE external_source = ?", correspondentSource)
	if err != nil {
		return nil, err
	}
	known := map[string]bool{}
	for _, ref := range refs {
		known[or(ref, "")] = true
	}
	out := []contract.DocumentSuggestion{}
	for _, conn := range connections {
		type correspondent struct {
			ID   int64
			Name string
		}
		rows, err := db.Query[correspondent](c.DB, "SELECT correspondent_id, correspondent_name FROM external_documents"+
			" WHERE connection_id = ? AND owner_visible = 1 AND correspondent_id IS NOT NULL AND correspondent_name <> ''", conn.ID)
		if err != nil {
			return nil, err
		}
		counts := map[int64]*contract.DocumentSuggestion{}
		for _, r := range rows {
			ref := conn.Kind + ":" + strconv.FormatInt(r.ID, 10)
			if seen := counts[r.ID]; seen != nil {
				*seen.DocumentCount++
			} else if !known[ref] {
				counts[r.ID] = &contract.DocumentSuggestion{Kind: "contact", Provider: conn.Kind, CorrespondentID: &r.ID, Name: &r.Name,
					DocumentCount: ptr(int64(1)), ExternalSource: ptr(correspondentSource), ExternalRef: &ref}
			}
		}
		for _, s := range counts {
			out = append(out, *s)
		}
	}
	slices.SortStableFunc(out, func(a, b contract.DocumentSuggestion) int {
		return cmp.Or(collate.Compare(*a.Name, *b.Name), cmp.Compare(*a.CorrespondentID, *b.CorrespondentID))
	})
	return out, nil
}

var documentSearchWord = regexp.MustCompile(`[\p{L}\p{N}]+`)

// searchLinkedDocuments finds the titles (never the text of a document) of linked documents that match every word. Only
// documents the person's own connection can read are searched, so a document somebody else linked from their private
// account never shows up for them.
func searchLinkedDocuments(c *app.Ctx, userID, text string, limit int64) ([]contract.SearchHit, error) {
	out := []contract.SearchHit{}
	words := documentSearchWord.FindAllString(strings.ToLower(norm.NFKC.String(text)), 8)
	if len(words) == 0 || limit < 1 {
		return out, nil
	}
	for _, provider := range contract.DocumentProviders {
		conn, err := documentConnection(c, provider, userID)
		if err != nil {
			return nil, err
		}
		if conn == nil {
			continue
		}
		var f db.Filter
		f.Add("d.connection_id = ? AND d.owner_visible = 1 AND l.provider = ?", conn.ID, provider)
		for _, w := range words {
			f.Add(`lower(d.title) LIKE ? ESCAPE '\'`, likePattern(w))
		}
		type link struct {
			ExternalID int64
			Title      string
			OwnerType  string
			OwnerID    string
		}
		links, err := db.Query[link](c.DB, "SELECT d.external_id, d.title, l.owner_type, l.owner_id FROM external_documents d"+
			" JOIN document_links l ON l.external_id = d.external_id "+f.Where()+" ORDER BY d.external_id, l.created_at, l.id", f.Args...)
		if err != nil {
			return nil, err
		}
		// The first link of a document whose owner is still there says where it leads.
		done := int64(-1)
		for _, l := range links {
			if l.ExternalID == done {
				continue
			}
			owner, err := documentOwner(c, l.OwnerType, l.OwnerID)
			if err != nil {
				return nil, err
			}
			if owner != nil {
				done = l.ExternalID
				out = append(out, contract.SearchHit{Type: "document", ID: provider + ":" + strconv.FormatInt(l.ExternalID, 10),
					Title: l.Title, Snippet: owner.Title, URL: owner.URL})
			}
		}
	}
	slices.SortStableFunc(out, func(a, b contract.SearchHit) int {
		return cmp.Or(collate.Compare(a.Title, b.Title), collate.Compare(a.ID, b.ID))
	})
	return out[:min(int(limit), len(out))], nil
}
