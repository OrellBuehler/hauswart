package core

import "github.com/orellbuehler/hauswart/internal/app"

// openNoteCountSQL is a subquery for a select list: how many open notes the asset whose id column is given has.
func openNoteCountSQL(assetIDColumn string) string { panic("not ported: asset-notes/counts.ts") }

// assertNotesOfAsset checks that the notes are the asset's and open; it answers their ids once each.
func assertNotesOfAsset(c *app.Ctx, assetID string, noteIDs []string, field string) ([]string, error) {
	panic("not ported: asset-notes/resolve.ts")
}

func reopenNotesOf(c *app.Ctx, serviceLogIDs []string) error {
	panic("not ported: asset-notes/resolve.ts")
}

func resolveNotes(c *app.Ctx, noteIDs []string, serviceLogID string, userID *string) error {
	panic("not ported: asset-notes/resolve.ts")
}
