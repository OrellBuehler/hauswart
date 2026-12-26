package api

import (
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/files"
)

const thumbMime = "image/webp"

// Files on a documentation page are documentation, receipts on a cost entry (or a task of the receipt queue) are
// financial records: they need the scope of their owner.
func requireOwnerScope(p *app.Principal, ownerType string) error {
	switch ownerType {
	case "page":
		return p.RequireScopes("docs:write")
	case "cost", "ai_task":
		return p.RequireScopes("costs:write")
	}
	return nil
}

// requireNewOwnerScope also refuses the receipt queue, which gets its files itself.
func requireNewOwnerScope(p *app.Principal, ownerType string) error {
	if err := requireOwnerScope(p, ownerType); err != nil {
		return err
	}
	if ownerType == "ai_task" {
		return app.InvalidField("ownerType",
			"A task of the receipt queue has its file already; put another receipt in the queue with POST /ai-tasks")
	}
	return nil
}

func init() {
	bind(contract.OpAttachmentsUpload, func(r *Req[none, none, contract.UploadAttachmentRequest]) (contract.Attachment, error) {
		b := r.Body
		if err := requireNewOwnerScope(r.Principal, b.OwnerType); err != nil {
			return contract.Attachment{}, err
		}
		return core.UploadAttachment(r.Ctx, core.NewAttachment{
			Bytes: b.File.Bytes, Filename: b.File.Name, DeclaredMime: b.File.Type, OwnerType: b.OwnerType, OwnerID: b.OwnerID,
			Caption: b.Caption, GuestVisible: b.GuestVisible != nil && *b.GuestVisible, UploadedBy: &r.User.ID,
		})
	})

	bind(contract.OpAttachmentsFromURL, func(r *Req[none, none, contract.AttachFromURLRequest]) (contract.Attachment, error) {
		if err := requireNewOwnerScope(r.Principal, r.Body.OwnerType); err != nil {
			return contract.Attachment{}, err
		}
		return core.AttachFromURL(r.Call.R.Context(), r.Ctx, r.Body, &r.User.ID)
	})

	list(contract.OpAttachmentsList, core.ListAttachments)
	get(contract.OpAttachmentsGet, core.GetAttachment)

	bind(contract.OpAttachmentsUpdate, func(r *Req[contract.IDParams, none, contract.UpdateAttachmentRequest]) (contract.Attachment, error) {
		current, err := core.GetAttachment(r.Ctx, r.Params.ID)
		if err == nil {
			err = requireOwnerScope(r.Principal, current.OwnerType)
		}
		if err != nil {
			return contract.Attachment{}, err
		}
		return core.UpdateAttachment(r.Ctx, r.Params.ID, r.Body)
	})

	remove(contract.OpAttachmentsDelete, func(c *app.Ctx, id string) error {
		current, err := core.GetAttachment(c, id)
		if err == nil {
			err = requireOwnerScope(c.Principal, current.OwnerType)
		}
		if err != nil {
			return err
		}
		if current.OwnerType == "ai_task" {
			return app.Conflict(
				"This file belongs to a task of the receipt queue; delete the task instead (DELETE /ai-tasks/{id})")
		}
		return core.DeleteAttachment(c, id)
	})

	bind(contract.OpAttachmentsContent, func(r *Req[contract.IDParams, contract.AttachmentContentQuery, none]) (contract.Binary, error) {
		return serveAttachment(r.Ctx, r.Call, r.Params.ID, "content", r.Query.Download != nil && *r.Query.Download)
	})
	bind(contract.OpAttachmentsThumb, func(r *Req[contract.IDParams, none, none]) (contract.Binary, error) {
		return serveAttachment(r.Ctx, r.Call, r.Params.ID, "thumb", false)
	})

	bind(contract.OpAttachmentsPreview, func(r *Req[contract.IDParams, contract.AttachmentPreviewQuery, none]) (contract.Binary, error) {
		file, err := core.AttachmentPreview(r.Call.R.Context(), r.Ctx, r.Params.ID, r.Query.Pages)
		if err != nil {
			return contract.Binary{}, err
		}
		out, err := files.Answer(r.Call.R, files.Served{
			Mime: file.Mime, Filename: file.Filename, Disposition: "inline", ETag: file.ETag, Cache: "no-cache",
			Body: file.Bytes,
		})
		if err == nil && file.PageCount != nil {
			out.Header.Set(contract.PageCountHeader, strconv.Itoa(*file.PageCount))
		}
		return out, err
	})
}

func serveAttachment(c *app.Ctx, call *Call, id, variant string, download bool) (contract.Binary, error) {
	file, err := core.AttachmentFile(c, id, variant)
	if err != nil {
		return contract.Binary{}, err
	}
	served := files.Served{Mime: file.Mime, Filename: file.Filename, ETag: `"` + file.Sha256 + `"`, Path: file.Path}
	if variant == "thumb" {
		served.Mime, served.Filename, served.ETag = thumbMime, "thumbnail.webp", `"`+file.Sha256+`-thumb"`
	}
	served.Disposition = files.DefaultDisposition(served.Mime)
	if download {
		served.Disposition = "attachment"
	}
	return files.Answer(call.R, served)
}
