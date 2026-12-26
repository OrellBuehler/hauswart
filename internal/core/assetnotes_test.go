package core

import (
	"cmp"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestAssetNotesAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/assetnotes.json.gz", map[string]any{
		"getNote": getNote,
		"listNotes": func(c *app.Ctx, assetID string, q contract.ListAssetNotesQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return listNotes(c, assetID, q)
		},
		"createNote": createNote,
		"updateNote": updateNote,
		"deleteNote": DeleteNote,
		"titleOfNote": func(_ *app.Ctx, body string) string {
			return titleOfNote(body)
		},
		"noteToDefect": noteToDefect,
		"assertNotesOfAsset": func(c *app.Ctx, assetID string, ids []string, field string) ([]string, error) {
			return assertNotesOfAsset(c, assetID, ids, cmp.Or(field, "resolvedNoteIds"))
		},
		// An init here.
	}, "registerAssetNoteEvents")
}
