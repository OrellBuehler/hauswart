package core

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"reflect"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// documentWarranty is the column custom_fields_json.
type documentWarranty struct {
	WarrantyUntil         *string `json:"warrantyUntil"`
	WarrantyExtendedUntil *string `json:"warrantyExtendedUntil"`
}

var noWarranty = jsontext.Value(`{"warrantyUntil":null,"warrantyExtendedUntil":null}`)

func documentMeta(r row.ExternalDocument) (DocumentMeta, error) {
	var warranty documentWarranty
	err := json.Unmarshal(r.CustomFields, &warranty)
	meta := wire[DocumentMeta](r, "WarrantyUntil", "WarrantyExtendedUntil")
	meta.WarrantyUntil, meta.WarrantyExtendedUntil = warranty.WarrantyUntil, warranty.WarrantyExtendedUntil
	return meta, err
}

// cachedMetas is the cached documents of a condition in the provider-neutral shape.
func cachedMetas(c *app.Ctx, where string, args ...any) ([]DocumentMeta, error) {
	rows, err := db.List[row.ExternalDocument](c.DB, where, args...)
	if err != nil {
		return nil, err
	}
	out := make([]DocumentMeta, len(rows))
	for i, r := range rows {
		if out[i], err = documentMeta(r); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// cachedDocuments is the connection's rows for these documents, by external id.
func cachedDocuments(c *app.Ctx, connectionID string, externalIDs []int64) (map[int64]row.ExternalDocument, error) {
	rows, err := db.List[row.ExternalDocument](c.DB, "WHERE connection_id = ? AND external_id IN (?)", connectionID, db.In(externalIDs))
	out := make(map[int64]row.ExternalDocument, len(rows))
	for _, r := range rows {
		out[r.ExternalID] = r
	}
	return out, err
}

// storeDocument writes one row. A row that is read again unchanged (every sync reads the documents a link points at)
// only moves synced_at: updated_at stays, so `GET /sync/state` does not report a change for the sync's rounds.
func storeDocument(c *app.Ctx, next row.ExternalDocument) error {
	old, err := db.Find[row.ExternalDocument](c.DB, "WHERE connection_id = ? AND external_id = ?", next.ConnectionID, next.ExternalID)
	if err != nil {
		return err
	}
	set := db.Set{"provider": next.Provider, "connection_id": next.ConnectionID, "external_id": next.ExternalID, "title": next.Title,
		"created_date": next.CreatedDate, "modified_at": next.ModifiedAt, "correspondent_id": next.CorrespondentID,
		"correspondent_name": next.CorrespondentName, "tag_ids": next.TagIDs, "tag_names": next.TagNames, "mime_type": next.MimeType,
		"page_count": next.PageCount, "custom_fields_json": next.CustomFields, "note_count": next.NoteCount,
		"owner_visible": next.OwnerVisible, "synced_at": c.Instant(), "updated_at": c.Instant()}
	if old == nil {
		set["created_at"] = c.Instant()
		_, err = db.Insert[row.ExternalDocument](c.DB, set)
		return err
	}
	next.ID, next.SyncedAt, next.CreatedAt, next.UpdatedAt = old.ID, old.SyncedAt, old.CreatedAt, old.UpdatedAt
	if reflect.DeepEqual(*old, next) {
		set["updated_at"] = old.UpdatedAt
	}
	_, err = db.Update[row.ExternalDocument](c.DB, set, "WHERE id = ?", old.ID)
	return err
}

// UpsertDocuments stores what a connection's account saw of these documents (insert or update, visible).
func UpsertDocuments(c *app.Ctx, connectionID, provider string, metas []DocumentMeta) error {
	return c.Tx(func() error {
		for _, m := range metas {
			r := wire[row.ExternalDocument](m, "ID", "Provider", "ConnectionID", "CustomFields", "OwnerVisible", "SyncedAt", "CreatedAt", "UpdatedAt")
			r.Provider, r.ConnectionID, r.OwnerVisible = provider, connectionID, true
			r.TagIDs, r.TagNames = append([]int64{}, m.TagIDs...), append([]string{}, m.TagNames...)
			warranty, err := json.Marshal(documentWarranty{m.WarrantyUntil, m.WarrantyExtendedUntil})
			if err != nil {
				return err
			}
			r.CustomFields = warranty
			if err := storeDocument(c, r); err != nil {
				return err
			}
		}
		return nil
	})
}

// MarkDocumentsInvisible: the connection asked for these documents and the provider did not show them. They stay as not
// visible (so a link to one says "not shared") but nothing of their content is kept.
func MarkDocumentsInvisible(c *app.Ctx, connectionID, provider string, externalIDs []int64) error {
	return c.Tx(func() error {
		for _, id := range externalIDs {
			err := storeDocument(c, row.ExternalDocument{Provider: provider, ConnectionID: connectionID, ExternalID: id,
				TagIDs: []int64{}, TagNames: []string{}, CustomFields: noWarranty})
			if err != nil {
				return err
			}
		}
		return nil
	})
}
