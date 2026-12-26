package core

import (
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/logs"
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
	out := wire[contract.Attachment](a, "URL", "ThumbURL")
	out.URL = "/api/v1/attachments/" + a.ID + "/content"
	if a.ThumbPath != nil {
		out.ThumbURL = new("/api/v1/attachments/" + a.ID + "/thumb")
	}
	return out
}

var fileErrors = map[string]struct {
	status  int
	message string
}{
	files.CodeEmpty:           {http.StatusBadRequest, "The file is empty"},
	files.CodeTooLarge:        {http.StatusRequestEntityTooLarge, "The file is too large"},
	files.CodeUnsupportedType: {http.StatusUnsupportedMediaType, "This file type is not supported"},
	files.CodeUnsupportedHEIC: {http.StatusUnsupportedMediaType, "HEIC images are not supported; send JPEG, PNG or WebP"},
	files.CodeCorruptImage:    {http.StatusBadRequest, "The image is damaged or cannot be read"},
	files.CodeImageTooLarge:   {http.StatusRequestEntityTooLarge, "The image has too many pixels"},
}

// fileError turns a refused file into the answer of the API.
func fileError(err error) error {
	refused, ok := errors.AsType[*files.Error](err)
	if !ok {
		return err
	}
	if refused.Code == files.CodeInvalidPath {
		return app.NotFound("File")
	}
	e := fileErrors[refused.Code]
	return app.Invalid(e.message).WithStatus(e.status).With(map[string]any{"code": refused.Code})
}

var jobs = struct {
	sync.Mutex
	idle    *sync.Cond
	running int
}{}

func init() { jobs.idle = sync.NewCond(&jobs.Mutex) }

// background runs a job after the answer, tracked so a shutdown and tests can wait for it; an error is logged as the event.
func background(event string, job func(c *app.Ctx) error) {
	jobs.Lock()
	jobs.running++
	jobs.Unlock()
	go func() {
		defer func() {
			if p := recover(); p != nil {
				logs.Error(event, fmt.Errorf("panic: %v", p))
			}
			jobs.Lock()
			jobs.running--
			jobs.idle.Broadcast()
			jobs.Unlock()
		}()
		if err := job(app.Background()); err != nil {
			logs.Error(event, err)
		}
	}()
}

// SettleBackground waits until no background job runs.
func SettleBackground() {
	jobs.Lock()
	defer jobs.Unlock()
	for jobs.running > 0 {
		jobs.idle.Wait()
	}
}

// Attachments have no foreign key on their owner: each type names the table that holds it.
var attachmentOwners = map[string]string{
	"asset":            "assets",
	"room":             "rooms",
	"page":             "doc_pages",
	"task":             "tasks",
	"defect":           "defects",
	"service_log":      "service_log",
	"part":             "parts",
	"asset_hint":       "asset_hints",
	"contact":          "contacts",
	"cost":             "cost_entries",
	"insurance_policy": "insurance_policies",
	"asset_note":       "asset_notes",
	"tire_set":         "tire_sets",
	"appointment":      "appointments",
	"ai_task":          "ai_tasks",
	"task_step":        "task_steps",
}

func assertAttachmentOwner(c *app.Ctx, ownerType, ownerID string) error {
	table, known := attachmentOwners[ownerType]
	if !known {
		return app.InvalidField("ownerType", "Attachments are not available for this")
	}
	ok, err := found(c, "SELECT 1 FROM "+table+" WHERE id = ?", ownerID)
	if err == nil && !ok {
		return app.InvalidField("ownerId", "Owner does not exist")
	}
	return err
}

// found says whether the query has a row.
func found(c *app.Ctx, query string, args ...any) (bool, error) {
	n, err := db.Value[int64](c.DB, "SELECT EXISTS ("+query+")", args...)
	return n > 0, err
}

// storeAttachmentFile checks and stores the bytes; no row is written.
func storeAttachmentFile(a NewAttachment) (files.Stored, error) {
	stored, err := files.Put(files.Root(), a.Bytes, a.Filename, a.DeclaredMime)
	return stored, fileError(err)
}

// insertAttachment writes the row for a stored file; the caller has checked the owner.
func insertAttachment(c *app.Ctx, s files.Stored, a NewAttachment) (row.Attachment, error) {
	return db.Insert[row.Attachment](c.DB, db.Set{
		"sha256": s.SHA256, "path": s.Path, "thumb_path": s.ThumbPath, "mime": s.Mime, "size": s.Size,
		"width": s.Width, "height": s.Height, "filename": s.Filename, "caption": filled(a.Caption),
		"guest_visible": a.GuestVisible, "owner_type": a.OwnerType, "owner_id": a.OwnerID, "uploaded_by": a.UploadedBy,
	})
}

// AddAttachment stores the file and writes the row (createAttachment).
func AddAttachment(c *app.Ctx, a NewAttachment) (row.Attachment, error) {
	if err := assertAttachmentOwner(c, a.OwnerType, a.OwnerID); err != nil {
		return row.Attachment{}, err
	}
	stored, err := storeAttachmentFile(a)
	if err != nil {
		return row.Attachment{}, err
	}
	return insertAttachment(c, stored, a)
}

// copyAttachment writes a second row for the same file; it is not shown to guests.
func copyAttachment(c *app.Ctx, source row.Attachment, ownerType, ownerID string) (row.Attachment, error) {
	return insertAttachment(c, files.Stored{
		SHA256: source.Sha256, Path: source.Path, ThumbPath: source.ThumbPath, Mime: source.Mime, Size: source.Size,
		Width: source.Width, Height: source.Height, Filename: source.Filename,
	}, NewAttachment{Caption: source.Caption, OwnerType: ownerType, OwnerID: ownerID, UploadedBy: source.UploadedBy})
}

// moveAttachment gives the attachment another owner.
func moveAttachment(c *app.Ctx, id, ownerType, ownerID string) error {
	_, err := db.Update[row.Attachment](c.DB, db.Set{"owner_type": ownerType, "owner_id": ownerID}, "WHERE id = ?", id)
	return err
}

// findAttachment is nil when there is none.
func findAttachment(c *app.Ctx, id string) (*row.Attachment, error) {
	return db.Get[row.Attachment](c.DB, id)
}

func getAttachment(c *app.Ctx, id string) (row.Attachment, error) {
	a, err := findAttachment(c, id)
	if err != nil || a == nil {
		return row.Attachment{}, orNotFound(err, "Attachment")
	}
	return *a, nil
}

// UploadAttachment is AddAttachment as the API answers it.
func UploadAttachment(c *app.Ctx, a NewAttachment) (contract.Attachment, error) {
	stored, err := AddAttachment(c, a)
	if err != nil {
		return contract.Attachment{}, err
	}
	return wireAttachment(stored), nil
}

func GetAttachment(c *app.Ctx, id string) (contract.Attachment, error) {
	a, err := getAttachment(c, id)
	return wireAttachment(a), err
}

func ListAttachments(c *app.Ctx, q contract.ListAttachmentsQuery) (contract.Page[contract.Attachment], error) {
	rows, err := db.List[row.Attachment](c.DB, "WHERE owner_type = ? AND owner_id = ? ORDER BY created_at, id",
		q.OwnerType, q.OwnerID)
	if err != nil {
		return contract.Page[contract.Attachment]{}, err
	}
	return paginate(rows, q.Cursor, q.Limit, wireAttachment)
}

func attachmentsByID(c *app.Ctx, ids []string) (map[string]row.Attachment, error) {
	if len(ids) == 0 {
		return map[string]row.Attachment{}, nil
	}
	rows, err := db.List[row.Attachment](c.DB, "WHERE id IN (?)", db.In(ids))
	return byID(rows, func(a row.Attachment) string { return a.ID }), err
}

func UpdateAttachment(c *app.Ctx, id string, patch contract.UpdateAttachmentRequest) (contract.Attachment, error) {
	var updated *row.Attachment
	err := c.Tx(func() error {
		current, err := getAttachment(c, id)
		if err != nil {
			return err
		}
		if updated, err = db.UpdateOne[row.Attachment](c.DB, db.From(patch), "WHERE id = ?", id); err != nil {
			return err
		}
		if patch.GuestVisible != nil && *patch.GuestVisible != current.GuestVisible {
			attachmentsChanged(c, id)
		}
		return nil
	})
	if err != nil {
		return contract.Attachment{}, err
	}
	return wireAttachment(*updated), nil
}

// attachmentsChanged tells the listeners once the change is committed.
func attachmentsChanged(c *app.Ctx, ids ...string) {
	after := c.Fork()
	c.DB.AfterCommit(func() {
		if err := OnAttachmentsChanged.Emit(after, ids); err != nil {
			logs.Error("attachments.listener_failed", err)
		}
	})
}

// isShaReferenced: something still uses the stored file, an attachment or the 3D model of a vehicle (a new owner of
// stored files is added here, or the orphan sweep deletes what it holds).
func isShaReferenced(c *app.Ctx, sha256 string) (bool, error) {
	return found(c, `SELECT 1 FROM attachments WHERE sha256 = ?1 UNION ALL SELECT 1 FROM vehicle_models WHERE sha256 = ?1`,
		sha256)
}

// sweepStoredFile deletes a stored file unless something refers to it.
func sweepStoredFile(c *app.Ctx, sha256 string) (bool, error) {
	deleted, err := files.DeleteIfUnreferenced(files.Root(), sha256, c.Now, func(sha string) (bool, error) {
		return isShaReferenced(c, sha)
	})
	return deleted, fileError(err)
}

// DeleteAttachment removes the row, clears an asset photo that pointed at it and sweeps the file when unused.
func DeleteAttachment(c *app.Ctx, id string) error {
	a, err := getAttachment(c, id)
	if err != nil {
		return err
	}
	err = c.Tx(func() error {
		if _, err := db.Update[row.Asset](c.DB, db.Set{"photo_attachment_id": nil}, "WHERE photo_attachment_id = ?", a.ID); err != nil {
			return err
		}
		if _, err := db.Delete[row.Attachment](c.DB, "WHERE id = ?", a.ID); err != nil {
			return err
		}
		attachmentsChanged(c, a.ID)
		return nil
	})
	if err != nil {
		return err
	}
	_, err = sweepStoredFile(c, a.Sha256)
	return err
}

// deleteOwnedAttachmentRows deletes only the rows and answers them, for releaseAttachments later.
func deleteOwnedAttachmentRows(c *app.Ctx, ownerType string, ownerIDs []string) ([]row.Attachment, error) {
	if len(ownerIDs) == 0 {
		return nil, nil
	}
	return db.Query[row.Attachment](c.DB, "DELETE FROM attachments WHERE owner_type = ? AND owner_id IN (?) RETURNING "+
		row.AttachmentTable.Cols(""), ownerType, db.In(ownerIDs))
}

// releaseAttachments tells the listeners about deleted rows and sweeps the files nothing else uses in the background,
// both once the deletion is committed.
func releaseAttachments(c *app.Ctx, rows []row.Attachment) error {
	if len(rows) == 0 {
		return nil
	}
	attachmentsChanged(c, mapSlice(rows, func(a row.Attachment) string { return a.ID })...)
	shas := distinct(mapSlice(rows, func(a row.Attachment) string { return a.Sha256 }))
	c.DB.AfterCommit(func() {
		background("attachments.sweep_failed", func(bg *app.Ctx) error {
			var errs []error
			for _, sha := range shas {
				_, err := sweepStoredFile(bg, sha)
				errs = append(errs, err)
			}
			return errors.Join(errs...)
		})
	})
	return nil
}

// removeOwnedAttachments deletes the attachments of the owners and, once committed, the files nothing else uses.
func removeOwnedAttachments(c *app.Ctx, ownerType string, ownerIDs ...string) error {
	rows, err := deleteOwnedAttachmentRows(c, ownerType, ownerIDs)
	if err != nil {
		return err
	}
	return releaseAttachments(c, rows)
}

// assertAssetPhoto: the photo of an asset is an image attached to it.
func assertAssetPhoto(c *app.Ctx, assetID, attachmentID string) error {
	ok, err := found(c, `SELECT 1 FROM attachments WHERE id = ? AND owner_type = 'asset' AND owner_id = ?
		AND mime LIKE 'image/%'`, attachmentID, assetID)
	if err == nil && !ok {
		return app.InvalidField("photoAttachmentId", "Must be an image attachment of this asset")
	}
	return err
}

// attachmentPath is the file of the stored attachment on disk; variant is content or thumb. "" when it is gone.
func attachmentPath(a row.Attachment, variant string) (string, error) {
	path := a.Path
	if variant == "thumb" {
		if a.ThumbPath == nil {
			return "", nil
		}
		path = *a.ThumbPath
	}
	full, err := files.Open(files.Root(), path)
	return full, fileError(err)
}

// storedPath is attachmentPath for a file that has to be there: one that is gone is logged (id only) and a 404. A PDF
// has no thumbnail, which is no loss to log.
func storedPath(a row.Attachment, variant string) (string, error) {
	path, err := attachmentPath(a, variant)
	if err == nil && path == "" {
		if variant == "content" || a.ThumbPath != nil {
			logs.Failed("attachments.file_missing", "id", a.ID)
		}
		return "", app.NotFound("File")
	}
	return path, err
}

// StoredAttachment is a stored file on disk.
type StoredAttachment struct{ Path, Filename, Mime, Sha256 string }

// AttachmentFile is the file of an attachment; variant is content or thumb.
func AttachmentFile(c *app.Ctx, id, variant string) (StoredAttachment, error) {
	a, err := getAttachment(c, id)
	if err != nil {
		return StoredAttachment{}, err
	}
	path, err := storedPath(a, variant)
	if err != nil {
		return StoredAttachment{}, err
	}
	return StoredAttachment{path, a.Filename, a.Mime, a.Sha256}, nil
}

var shardName = regexp.MustCompile(`^[0-9a-f]{2}$`)
var storedName = regexp.MustCompile(`^[0-9a-f]{64}$`)

const staleTemp = 24 * 60 * 60 * 1000

// sweepOrphanFiles deletes stored files nothing refers to (a failed upload, a deletion within the first minute of a
// file's life, a crash) and temp files of interrupted writes older than a day.
func sweepOrphanFiles(c *app.Ctx) (removed, temps int, err error) {
	root := files.Root()
	shards, err := os.ReadDir(root)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, 0, nil
	}
	if err != nil {
		return 0, 0, err
	}
	for _, shard := range shards {
		if !shardName.MatchString(shard.Name()) {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(root, shard.Name()))
		if err != nil {
			return removed, temps, err
		}
		for _, entry := range entries {
			name := entry.Name()
			switch {
			case storedName.MatchString(name):
				deleted, err := sweepStoredFile(c, name)
				if err != nil {
					return removed, temps, err
				}
				if deleted {
					removed++
				}
			case filepath.Ext(name) == ".tmp":
				info, err := entry.Info()
				if err != nil {
					return removed, temps, err
				}
				if c.Now-info.ModTime().UnixMilli() > staleTemp {
					if err := os.Remove(filepath.Join(root, shard.Name(), name)); err != nil {
						return removed, temps, err
					}
					temps++
				}
			}
		}
	}
	return removed, temps, nil
}

// SweepAttachments is one run of the housekeeping of the files directory: five minutes after the start, then daily.
func SweepAttachments(c *app.Ctx) error {
	removed, temps, err := sweepOrphanFiles(c)
	if removed > 0 || temps > 0 {
		logs.Info("attachments.sweep", "files", removed, "temps", temps)
	}
	return err
}
