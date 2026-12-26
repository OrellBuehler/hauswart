package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/row"
)

// NewAttachment is a file to store for an owner.
type NewAttachment struct {
	Bytes        []byte
	Filename     string
	DeclaredMime string
	OwnerType    string
	OwnerID      string
	Caption      *string
	GuestVisible bool
	UploadedBy   *string
}

// wireAttachment is the attachment as the API shows it.
func wireAttachment(a row.Attachment) contract.Attachment {
	panic("not ported: attachments/attachments.ts")
}

// background runs a job after the answer, tracked so a shutdown and tests can wait for it; an error is logged as the event.
func background(event string, job func(c *app.Ctx) error) {
	panic("not ported: attachments/attachments.ts trackBackground")
}

func getAttachment(c *app.Ctx, id string) (row.Attachment, error) {
	panic("not ported: attachments/attachments.ts")
}

// findAttachment is nil when there is none.
func findAttachment(c *app.Ctx, id string) (*row.Attachment, error) {
	panic("not ported: attachments/attachments.ts")
}

// AddAttachment stores the file and writes the row (createAttachment).
func AddAttachment(c *app.Ctx, a NewAttachment) (row.Attachment, error) {
	panic("not ported: attachments/attachments.ts")
}

// attachmentPath is the file of the stored attachment on disk; variant is content or thumb. "" when it is gone.
func attachmentPath(a row.Attachment, variant string) (string, error) {
	panic("not ported: attachments/attachments.ts openAttachmentFile")
}

// removeOwnedAttachments deletes the attachments of the owners and, once committed, the files nothing else uses.
func removeOwnedAttachments(c *app.Ctx, ownerType string, ownerIDs ...string) error {
	panic("not ported: attachments/attachments.ts")
}

// deleteOwnedAttachmentRows deletes only the rows and answers them, for releaseAttachments later.
func deleteOwnedAttachmentRows(c *app.Ctx, ownerType string, ownerIDs []string) ([]row.Attachment, error) {
	panic("not ported: attachments/attachments.ts")
}

// releaseAttachments removes the files of deleted rows that nothing else uses.
func releaseAttachments(c *app.Ctx, rows []row.Attachment) error {
	panic("not ported: attachments/attachments.ts")
}

func isShaReferenced(c *app.Ctx, sha256 string) (bool, error) {
	panic("not ported: attachments/attachments.ts")
}

// sweepStoredFile deletes a stored file unless something refers to it.
func sweepStoredFile(c *app.Ctx, sha256 string) (bool, error) {
	panic("not ported: attachments/attachments.ts")
}

func attachmentsByID(c *app.Ctx, ids []string) (map[string]row.Attachment, error) {
	panic("not ported: attachments/attachments.ts")
}

// assertAssetPhoto: the photo of an asset is an image attached to it.
func assertAssetPhoto(c *app.Ctx, assetID, attachmentID string) error {
	panic("not ported: attachments/attachments.ts")
}

// copyAttachment writes a second row for the same file.
func copyAttachment(c *app.Ctx, source row.Attachment, ownerType, ownerID string) (row.Attachment, error) {
	panic("not ported: attachments/attachments.ts")
}

// moveAttachment gives the attachment another owner.
func moveAttachment(c *app.Ctx, id, ownerType, ownerID string) error {
	panic("not ported: attachments/attachments.ts")
}
