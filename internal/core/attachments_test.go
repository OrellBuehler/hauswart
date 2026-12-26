package core

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Stored pictures are not in the recording (the encoders differ, so their bytes, hash and size do), nor are refused
// files: the service of TypeScript throws its own error there, which the API tests see as what Go answers.
func TestAttachmentsAgainstTypeScript(t *testing.T) {
	t.Setenv("HAUSWART_FILES_DIR", t.TempDir())
	golden.ReplayDB(t, "testdata/attachments.json.gz", map[string]any{
		"createAttachment": func(c *app.Ctx, in struct {
			Bytes struct {
				Bytes []byte `json:"$bytes"`
			} `json:"bytes"`
			Filename     string  `json:"filename"`
			DeclaredMime string  `json:"declaredMime"`
			OwnerType    string  `json:"ownerType"`
			OwnerID      string  `json:"ownerId"`
			Caption      *string `json:"caption"`
			GuestVisible bool    `json:"guestVisible"`
			UploadedBy   *string `json:"uploadedBy"`
		}) (row.Attachment, error) {
			return AddAttachment(c, NewAttachment{Bytes: in.Bytes.Bytes, Filename: in.Filename, DeclaredMime: in.DeclaredMime,
				OwnerType: in.OwnerType, OwnerID: in.OwnerID, Caption: in.Caption, GuestVisible: in.GuestVisible, UploadedBy: in.UploadedBy})
		},
		"assertAssetPhoto": assertAssetPhoto,
		"attachmentsById":  attachmentsByID,
		"getAttachment":    getAttachment,
		"listAttachments": func(c *app.Ctx, q contract.ListAttachmentsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListAttachments(c, q)
		},
		"updateAttachment": UpdateAttachment,
		"deleteAttachment": DeleteAttachment,
		"removeOwnedAttachments": func(c *app.Ctx, ownerType string, owners jsontext.Value) error {
			var ids []string
			if owners.Kind() == '[' {
				if err := json.Unmarshal(owners, &ids); err != nil {
					return err
				}
			} else {
				var id string
				if err := json.Unmarshal(owners, &id); err != nil {
					return err
				}
				ids = []string{id}
			}
			return removeOwnedAttachments(c, ownerType, ids...)
		},
		// It reads the files of the test that recorded it.
	}, "sweepOrphanFiles")
}
