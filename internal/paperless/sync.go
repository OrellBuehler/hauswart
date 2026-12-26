package paperless

import (
	"context"
	"encoding/json/v2"
	"errors"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Changed documents are asked for from this long before the newest one seen, so that a tie never hides one.
const overlapMS = 1000

type syncResult struct {
	// status is ok, failed or backoff.
	status   string
	code     string
	failures int64
	full     bool
	// stored counts the documents read (the changed ones plus every linked one), hidden the linked ones the account cannot
	// see, removed the rows a full read dropped because nothing needs them any more.
	stored, hidden, removed int
}

// scopeTags are the tags whose documents are synced: the household's, the receipts and the manuals.
func scopeTags(config contract.DocumentProviderConfig) []int64 {
	tags := slices.Concat([]int64{}, config.SharedTagIDs, config.ReceiptTagIDs, config.ManualTagIDs)
	slices.Sort(tags)
	return slices.Compact(tags)
}

// syncConnection reads one person's view of the documents into the cache: the changed documents with a tag of the scope
// (all of them on the first read, after a change of address or scope, and once a day, which also drops documents that
// left the scope or the account's view) and, every time, every document a link points at. A linked document the account
// cannot see is kept as not visible, without its content. The warranty dates of assets that follow their documents are
// brought up to date afterwards. A connection that keeps failing is left alone for a while unless ignoreBackoff.
func syncConnection(ctx context.Context, c *app.Ctx, conn row.Connection, ignoreBackoff bool) (syncResult, error) {
	if !ignoreBackoff && !core.DueForAttempt(conn, c.Now, 0) {
		return syncResult{status: "backoff"}, nil
	}
	result, err := readInto(ctx, c, conn)
	if err == nil {
		return result, nil
	}
	// The server is stopping: that is no failure of the connection.
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	code := db.Code(err)
	if failure, ok := errors.AsType[*core.IntegrationError](err); ok {
		code = failure.Code
	} else if code == "" {
		code = logs.Kind(err)
	}
	// The short code only: messages can carry addresses, bodies never reach them.
	logs.Failed("paperless.sync_failed", "code", code)
	failures, err := core.RecordConnectionFailure(c, conn, code)
	return syncResult{status: "failed", code: code, failures: failures}, err
}

func readInto(ctx context.Context, c *app.Ctx, conn row.Connection) (syncResult, error) {
	result := syncResult{status: "ok"}
	resolved, err := core.ResolveConnection(c, conn)
	if err != nil {
		return result, err
	}
	config := core.DocumentConfig(resolved.Config)
	cl, err := newClient(resolved)
	if err != nil {
		return result, err
	}
	names, err := cl.taxonomy(ctx)
	if err != nil {
		return result, err
	}
	store := func(documents []document) error {
		result.stored += len(documents)
		return core.UpsertDocuments(c, conn.ID, Kind, metas(documents, names, config))
	}

	// What a cache was built from: a different value means that it is read again from scratch.
	tags := scopeTags(config)
	hash, err := json.Marshal([]any{tags, config.WarrantyFieldID.V, config.WarrantyExtendedFieldID.V})
	if err != nil {
		return result, err
	}
	state, err := db.Find[row.ExternalDocumentSync](c.DB, "WHERE connection_id = ?", conn.ID)
	if err != nil {
		return result, err
	}
	result.full = state == nil || state.BaseURL != conn.BaseURL || state.ScopeHash != string(hash) || state.LastFullAt == nil ||
		c.Now-int64(*state.LastFullAt) > dates.DayMS

	var newest *string
	var newestAt int64
	if !result.full && state.LastModified != nil {
		at, ok := dates.ParseInstant(*state.LastModified)
		if !ok {
			return result, errors.New("the stored modification instant is not valid")
		}
		newest, newestAt = state.LastModified, at
	}
	if len(tags) > 0 {
		query := documentQuery{tagsAny: tags, ordering: "modified", pageSize: listPageSize}
		if newest != nil {
			query.modifiedAfter = dates.ISO(newestAt - overlapMS)
		}
		err := pages(ctx, cl, "documents", query.values(), func(documents []document) error {
			for _, d := range documents {
				if d.Modified == nil {
					continue
				}
				if at, ok := dates.ParseInstant(*d.Modified); newest == nil || ok && at > newestAt {
					newest, newestAt = d.Modified, at
				}
			}
			return store(documents)
		})
		if err != nil {
			return result, err
		}
	}

	// Documents that links point at, as far as this connection's instance is concerned.
	linked, err := db.Query[int64](c.DB, "SELECT DISTINCT external_id FROM document_links WHERE provider = ? AND (connection_id IS NULL"+
		" OR connection_id IN (SELECT id FROM connections WHERE kind = ? AND base_url = ?)) ORDER BY external_id", Kind, Kind, conn.BaseURL)
	if err != nil {
		return result, err
	}
	for chunk := range slices.Chunk(linked, listPageSize) {
		documents, err := cl.documents(ctx, documentQuery{idIn: chunk, pageSize: listPageSize})
		if err != nil {
			return result, err
		}
		if err := store(documents); err != nil {
			return result, err
		}
		missing := slices.DeleteFunc(slices.Clone(chunk), func(id int64) bool {
			return slices.ContainsFunc(documents, func(d document) bool { return d.ID == id })
		})
		if err := core.MarkDocumentsInvisible(c, conn.ID, Kind, missing); err != nil {
			return result, err
		}
		result.hidden += len(missing)
	}

	err = c.Tx(func() error {
		lastFull := new(c.Instant())
		if result.full {
			removed, err := db.Delete[row.ExternalDocument](c.DB, "WHERE connection_id = ? AND synced_at < ?", conn.ID, c.Now)
			if err != nil {
				return err
			}
			result.removed = int(removed)
		} else {
			lastFull = state.LastFullAt
		}
		_, err := db.InsertOr[row.ExternalDocumentSync](c.DB, db.Set{"connection_id": conn.ID, "base_url": conn.BaseURL,
			"scope_hash": string(hash), "last_modified": newest, "last_full_at": lastFull, "created_at": c.Instant(),
			"updated_at": c.Instant()},
			"ON CONFLICT(connection_id) DO UPDATE SET base_url = excluded.base_url, scope_hash = excluded.scope_hash,"+
				" last_modified = excluded.last_modified, last_full_at = excluded.last_full_at, updated_at = excluded.updated_at")
		return err
	})
	if err != nil {
		return result, err
	}
	if _, err := core.ApplyDocumentWarranties(c, nil); err != nil {
		return result, err
	}
	return result, core.RecordConnectionOK(c, conn.ID)
}

// syncAll syncs every enabled connection, one after the other; the results are by connection id.
func syncAll(ctx context.Context, c *app.Ctx, ignoreBackoff bool) (map[string]syncResult, error) {
	connections, err := core.EnabledConnections(c, Kind)
	if err != nil {
		return nil, err
	}
	out := map[string]syncResult{}
	for _, conn := range connections {
		if out[conn.ID], err = syncConnection(ctx, c, conn, ignoreBackoff); err != nil {
			return out, err
		}
	}
	return out, nil
}
