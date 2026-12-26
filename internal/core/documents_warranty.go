package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// warrantyRoles are the link roles whose document tells the warranty of the asset it is linked to.
var warrantyRoles = []string{"receipt", "warranty"}

// ApplyDocumentWarranties copies the warranty dates of linked documents to their assets (to one with an asset id) and
// answers the ids of the assets that changed.
//
// An asset follows its documents while its dates are empty or came from a document; a date somebody typed is never
// overwritten. With several documents the latest date of each field wins, and a document without a warranty date changes
// nothing. Each document is read from the cache of the connection that linked it, else from any connection that sees it.
func ApplyDocumentWarranties(c *app.Ctx, assetID *string) ([]string, error) {
	var f db.Filter
	f.Add("l.owner_type = 'asset' AND l.role IN (?)", db.In(warrantyRoles))
	if id := filled(assetID); id != nil {
		f.Add("l.owner_id = ?", *id)
	}
	type link struct {
		ID, AssetID string
		Fields      documentWarranty
	}
	// For each link the copy of its own connection comes first.
	links, err := db.Query[link](c.DB, "SELECT l.id, l.owner_id, d.custom_fields_json FROM document_links l JOIN external_documents d"+
		" ON d.provider = l.provider AND d.external_id = l.external_id AND d.owner_visible = 1 "+f.Where()+
		" ORDER BY l.rowid, d.connection_id IS NOT l.connection_id, d.rowid", f.Args...)
	if err != nil {
		return nil, err
	}
	var assets []string
	dates := map[string]documentWarranty{}
	previous := ""
	for _, l := range links {
		if l.ID == previous {
			continue
		}
		previous = l.ID
		if filled(l.Fields.WarrantyUntil) == nil && filled(l.Fields.WarrantyExtendedUntil) == nil {
			continue
		}
		seen, ok := dates[l.AssetID]
		if !ok {
			assets = append(assets, l.AssetID)
		}
		dates[l.AssetID] = documentWarranty{latestDate(seen.WarrantyUntil, l.Fields.WarrantyUntil),
			latestDate(seen.WarrantyExtendedUntil, l.Fields.WarrantyExtendedUntil)}
	}

	changed := []string{}
	err = c.Tx(func() error {
		for _, id := range assets {
			asset, err := db.Find[row.Asset](c.DB, "WHERE id = ? AND (warranty_source = 'document'"+
				" OR warranty_until IS NULL AND warranty_extended_until IS NULL)", id)
			if err != nil {
				return err
			}
			next := dates[id]
			if asset == nil || same(asset.WarrantyUntil, next.WarrantyUntil) &&
				same(asset.WarrantyExtendedUntil, next.WarrantyExtendedUntil) && asset.WarrantySource == "document" {
				continue
			}
			_, err = db.Update[row.Asset](c.DB, db.Set{"warranty_until": next.WarrantyUntil,
				"warranty_extended_until": next.WarrantyExtendedUntil, "warranty_source": "document", "updated_at": c.Instant()},
				"WHERE id = ?", id)
			if err != nil {
				return err
			}
			changed = append(changed, id)
		}
		return nil
	})
	return changed, err
}

func latestDate(a, b *string) *string {
	if filled(a) == nil || filled(b) != nil && *b > *a {
		return b
	}
	return a
}
