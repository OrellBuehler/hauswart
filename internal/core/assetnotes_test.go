package core

import (
	"cmp"
	"slices"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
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

func TestRevokedCompletionReopensItsNotes(t *testing.T) {
	s := golden.NewDB(t).Session()
	exec := func(query string) {
		if _, err := s.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	exec("PRAGMA foreign_keys = OFF")
	exec(`INSERT INTO service_log (id, asset_id, date, kind, title, description_md, completion_id, created_at, updated_at)
		VALUES ('written', 'a', '2026-01-01', 'service', 'x', '', 'revoked', 0, 0),
		('other', 'a', '2026-01-01', 'service', 'x', '', 'kept', 0, 0)`)
	exec(`INSERT INTO asset_notes (id, asset_id, body, status, resolved_at, service_log_id, defect_id, created_at, updated_at)
		VALUES ('1', 'a', 'x', 'resolved', 1, 'written', NULL, 0, 0),
		('2', 'a', 'x', 'resolved', 1, 'other', NULL, 0, 0),
		('3', 'a', 'x', 'resolved', 1, 'written', 'd', 0, 0)`)
	revoked := CompletionRevoked{Completion: CompletionFacts{ID: "revoked"}}
	if err := OnCompletionRevoked.Emit(app.New(s, 1), revoked); err != nil {
		t.Fatal(err)
	}
	open, err := db.Query[string](s, "SELECT id FROM asset_notes WHERE status = 'open' AND resolved_at IS NULL AND service_log_id IS NULL")
	if err != nil || !slices.Equal(open, []string{"1"}) {
		t.Fatalf("reopened %v, %v", open, err)
	}
}
