package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestServiceLogAgainstTypeScript(t *testing.T) {
	type task struct {
		AssetID *string `json:"assetId"`
		Title   string  `json:"title"`
	}
	golden.ReplayDB(t, "testdata/servicelog.json.gz", map[string]any{
		"listServiceLog": func(c *app.Ctx, q contract.ListServiceLogQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return listServiceLog(c, q)
		},
		"listAssetEntries": func(c *app.Ctx, assetID string, q contract.ListAssetServiceLogQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return listAssetServiceLog(c, assetID, q)
		},
		"getEntry":      getServiceLogEntry,
		"getAssetEntry": getAssetServiceLogEntry,
		"createEntry": func(c *app.Ctx, assetID string, in contract.CreateServiceLogRequest, createdBy *string, link struct {
			CompletionID *string `json:"completionId"`
		}) (contract.ServiceLogEntry, error) {
			return createServiceLogEntry(c, assetID, in, createdBy, link.CompletionID)
		},
		"updateEntry": updateServiceLogEntry,
		"deleteEntry": deleteServiceLogEntry,
		"checkCompletionLog": func(c *app.Ctx, t task, in contract.CompletionServiceLog) (string, error) {
			return or(t.AssetID, ""), checkCompletionLog(c, t.AssetID, in)
		},
		"logCompletion": func(c *app.Ctx, completionID string, t task, in contract.CompletionServiceLog, date string, createdBy *string) (contract.ServiceLogEntry, error) {
			return logCompletion(c, completionID, *t.AssetID, t.Title, in, date, createdBy)
		},
		"entryOfCompletion": entryOfCompletion,
	})
}
