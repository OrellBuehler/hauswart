package core

import "github.com/orellbuehler/hauswart/internal/app"

// MarkDocumentsInvisible: the connection's account no longer sees them.
func MarkDocumentsInvisible(c *app.Ctx, connectionID, provider string, externalIDs []int64) error {
	panic("not ported: documents/cache.ts")
}

func UpsertDocuments(c *app.Ctx, connectionID, provider string, metas []DocumentMeta) error {
	panic("not ported: documents/cache.ts")
}

// ResumeUploads goes on with uploads a restart interrupted.
func ResumeUploads() { panic("not ported: documents/uploads.ts") }

func PruneFinishedUploads(c *app.Ctx) (int64, error) { panic("not ported: documents/uploads.ts") }

// ApplyDocumentWarranties copies the warranty dates of linked documents to their assets (to one with an asset id) and
// answers the ids of the assets that changed.
func ApplyDocumentWarranties(c *app.Ctx, assetID *string) ([]string, error) {
	panic("not ported: documents/warranty.ts")
}
