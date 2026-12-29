// Pushing an attachment into the person's own document system: a job runs in the background and links the new document.
package core

import (
	"context"
	"errors"
	"io"
	"os"
	"regexp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const activeUploads = "status IN ('queued', 'uploading', 'processing')"

var fileExtension = regexp.MustCompile(`\.[^./\\]{1,10}$`)

func wireUpload(r row.DocumentUpload) contract.DocumentUpload {
	return wire[contract.DocumentUpload](r)
}

// GetDocumentUpload is a person's own job; anybody else's is a 404.
func GetDocumentUpload(c *app.Ctx, userID, jobID string) (contract.DocumentUpload, error) {
	job, err := db.Find[row.DocumentUpload](c.DB, "WHERE id = ? AND user_id = ?", jobID, userID)
	if err != nil || job == nil {
		return contract.DocumentUpload{}, orNotFound(err, "Upload")
	}
	return wireUpload(*job), nil
}

// AttachmentOwnerType is what an attachment hangs on, for the scope that pushing it needs.
func AttachmentOwnerType(c *app.Ctx, id string) (string, error) {
	a, err := getAttachment(c, id)
	return a.OwnerType, err
}

// PushAttachment starts pushing an attachment into the person's own document connection and answers the queued job at
// once. A job for the same attachment that is still running is answered instead of a second one.
func PushAttachment(c *app.Ctx, userID, attachmentID string, in contract.PushToDocumentsRequest) (contract.DocumentUpload, error) {
	var out contract.DocumentUpload
	a, err := getAttachment(c, attachmentID)
	if err != nil {
		return out, err
	}
	if !slices.Contains(contract.DocumentLinkOwnerTypes, a.OwnerType) {
		return out, app.InvalidField("ownerType", "A document cannot be linked to the owner of this attachment")
	}
	s, err := openDocumentSession(c, in.Provider, userID)
	if err != nil {
		return out, err
	}
	title := js.Cut(fileExtension.ReplaceAllString(a.Filename, ""), 128)
	if title == "" {
		title = "Dokument"
	}
	err = c.Tx(func() error {
		running, err := db.Find[row.DocumentUpload](c.DB, "WHERE connection_id = ? AND attachment_id = ? AND "+activeUploads,
			s.conn.ID, attachmentID)
		if err != nil || running != nil {
			if running != nil {
				out = wireUpload(*running)
			}
			return err
		}
		job, err := db.Insert[row.DocumentUpload](c.DB, db.Set{"provider": in.Provider, "connection_id": s.conn.ID, "user_id": userID,
			"attachment_id": attachmentID, "owner_type": a.OwnerType, "owner_id": a.OwnerID, "role": in.Role, "label": in.Label.V,
			"title": or(in.Title, title), "status": "queued", "duplicate": false,
			"created_at": c.Instant(), "updated_at": c.Instant()})
		if err != nil {
			return err
		}
		out = wireUpload(job)
		// The hand-over starts with the job: the answer still says queued, the row already uploading.
		if err := updateUpload(c, job.ID, db.Set{"status": "uploading"}); err != nil {
			return err
		}
		c.DB.AfterCommit(func() { startUpload(job.ID) })
		return nil
	})
	return out, err
}

func startUpload(jobID string) {
	background("documents.upload_failed", func(c *app.Ctx) error { return runUpload(c, jobID) })
}

func updateUpload(c *app.Ctx, jobID string, set db.Set) error {
	_, err := db.Update[row.DocumentUpload](c.DB, set, "WHERE id = ?", jobID)
	return err
}

// uploadErrorCode is the short code a job keeps of its failure.
func uploadErrorCode(err error) string {
	var failure *IntegrationError
	if errors.As(err, &failure) {
		return failure.Code
	}
	if e := app.AsError(err); e != nil {
		if details, ok := e.Details.(map[string]any); ok {
			if code, ok := details["code"].(string); ok {
				return code
			}
		}
		return e.Code
	}
	return "internal"
}

// runUpload runs one job from wherever it stands: a fresh one, or one resumed at `processing` after a restart.
func runUpload(c *app.Ctx, jobID string) error {
	job, err := db.Get[row.DocumentUpload](c.DB, jobID)
	if err != nil || job == nil || job.Status == "done" || job.Status == "failed" {
		return err
	}
	err = pushUpload(context.Background(), c, *job)
	if err == nil {
		return nil
	}
	code := uploadErrorCode(err)
	// The short code only: messages can carry addresses, bodies never reach them.
	logs.Failed("documents.upload_failed", "code", code)
	return updateUpload(app.Background(), job.ID, db.Set{"status": "failed", "error_code": code})
}

func pushUpload(ctx context.Context, c *app.Ctx, job row.DocumentUpload) error {
	s, err := openDocumentSession(c, job.Provider, job.UserID)
	if err != nil {
		return err
	}
	taskID := or(job.TaskID, "")
	if taskID == "" {
		if taskID, err = handOver(ctx, c, s, job); err != nil {
			return err
		}
	}
	outcome, err := s.provider.AwaitUpload(ctx, s.conn, taskID)
	if err != nil {
		return err
	}
	// Waiting can take minutes: what follows happens now.
	c = app.Background()
	c.DB.Origin = &db.Origin{UserID: &job.UserID, Source: contract.ActivitySourceAutomation}
	duplicate := &IntegrationError{Code: "duplicate", Message: "The file already exists."}
	if outcome.ExternalID == nil {
		return duplicate
	}
	externalID := *outcome.ExternalID
	var warning *string
	if !outcome.Duplicate {
		if err := updateUpload(c, job.ID, db.Set{"external_id": externalID}); err != nil {
			return err
		}
		if err := s.provider.ShareUploaded(ctx, s.conn, externalID); err != nil {
			logs.Failed("documents.share_failed", "code", uploadErrorCode(err))
			warning = ptr("permissions_failed")
		}
	}

	in := contract.CreateDocumentLinkRequest{Provider: job.Provider, ExternalID: externalID, OwnerType: job.OwnerType,
		OwnerID: job.OwnerID, Role: job.Role, Label: schema.Maybe(job.Label)}
	link, err := createDocumentLink(ctx, c, job.UserID, in)
	linkID := link.ID
	switch {
	case app.HasCode(err, contract.ErrorCodeConflict):
		// The same document is already linked there: nothing more to do.
		existing, findErr := db.Find[row.DocumentLink](c.DB, "WHERE provider = ? AND external_id = ? AND owner_type = ?"+
			" AND owner_id = ? AND role = ?", in.Provider, externalID, in.OwnerType, in.OwnerID, in.Role)
		if findErr != nil || existing == nil {
			return errors.Join(err, findErr)
		}
		linkID = existing.ID
	case outcome.Duplicate && app.HasCode(err, contract.ErrorCodeNotFound):
		// A document the provider already held may be one this account cannot read.
		return duplicate
	case err != nil:
		return err
	}
	return updateUpload(c, job.ID, db.Set{"status": "done", "external_id": externalID, "link_id": linkID,
		"duplicate": outcome.Duplicate, "warning": warning})
}

// handOver gives the file of the job's attachment to the provider and keeps the id of its task.
func handOver(ctx context.Context, c *app.Ctx, s documentSession, job row.DocumentUpload) (string, error) {
	a, err := getAttachment(c, job.AttachmentID)
	if err != nil {
		return "", err
	}
	path, err := attachmentPath(a, "content")
	if err != nil {
		return "", err
	}
	if path == "" {
		return "", &IntegrationError{Code: "file_missing", Message: "The file is gone."}
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	taskID, err := s.provider.StartUpload(ctx, s.conn, UploadRequest{
		Open: func() (io.ReadCloser, error) { return os.Open(path) },
		Size: info.Size(), Filename: a.Filename, ContentType: a.Mime, Title: job.Title})
	if err != nil {
		return "", err
	}
	return taskID, updateUpload(c, job.ID, db.Set{"status": "processing", "task_id": taskID})
}

// ResumeUploads goes on with uploads a restart interrupted: a job that was waiting for the provider's consumption task
// is picked up again; one that had not handed its file over (or was interrupted while doing so) is failed, the person
// pushes again (the provider recognises a file it already holds). The start-up calls it once.
func ResumeUploads(c *app.Ctx) error {
	jobs, err := db.List[row.DocumentUpload](c.DB, "WHERE "+activeUploads)
	if err != nil {
		return err
	}
	for _, job := range jobs {
		if job.Status == "processing" && or(job.TaskID, "") != "" {
			startUpload(job.ID)
		} else if err := updateUpload(c, job.ID, db.Set{"status": "failed", "error_code": "interrupted"}); err != nil {
			return err
		}
	}
	return nil
}

// PruneFinishedUploads removes finished jobs after a month; until then a person can look up what became of a push.
func PruneFinishedUploads(c *app.Ctx) (int64, error) {
	return db.Delete[row.DocumentUpload](c.DB, "WHERE status IN ('done', 'failed') AND updated_at < ?", c.Now-30*24*60*60*1000)
}
