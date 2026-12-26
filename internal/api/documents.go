package api

import (
	"net/http"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/files"
)

const documentCSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"

// sendDocumentFile passes a file of the provider on as it comes: only types that are safe to display keep their type
// (everything else is an octet-stream download), with nosniff, a CSP, and a private cache because every person reads it
// through their own account.
func sendDocumentFile[Q any](r *Req[contract.DocumentParams, Q, none], kind string, original bool) (contract.Binary, error) {
	file, err := core.OpenDocumentFile(r.Call.R.Context(), r.Ctx, r.User.ID, r.Params.Provider, r.Params.ExternalID, kind, original)
	if err != nil {
		return contract.Binary{}, err
	}
	disposition, policy := "attachment", documentCSP+"; sandbox"
	if kind != "download" && file.InlineSafe {
		disposition, policy = "inline", documentCSP+"; frame-ancestors 'self'"
		if file.ContentType != "application/pdf" {
			policy += "; sandbox"
		}
	}
	header := http.Header{}
	header.Set("Content-Type", file.ContentType)
	header.Set("Content-Disposition", files.ContentDisposition(disposition, file.Filename))
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Cross-Origin-Resource-Policy", "same-origin")
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("Content-Security-Policy", policy)
	header.Set("Cache-Control", "private, max-age=300")
	if file.Size != nil {
		header.Set("Content-Length", strconv.FormatInt(*file.Size, 10))
	}
	return contract.Binary{Status: http.StatusOK, Header: header, Stream: file.Body}, nil
}

// Links to a page belong to the documentation: they need the same scope as editing it.
func requirePageScope(p *app.Principal, ownerType string) error {
	if ownerType == "page" {
		return p.RequireScopes("docs:write")
	}
	return nil
}

func init() {
	bind(contract.OpDocumentsList, func(r *Req[none, contract.ListDocumentsQuery, none]) (contract.Page[contract.ExternalDocument], error) {
		return core.ListDocuments(r.Call.R.Context(), r.Ctx, r.User.ID, r.Query)
	})
	bind(contract.OpDocumentsSuggestions, func(r *Req[none, contract.DocumentSuggestionsQuery, none]) (contract.DocumentSuggestionsResponse, error) {
		return core.SuggestDocuments(r.Ctx, r.User.ID, r.Query.Kind)
	})
	bind(contract.OpDocumentsGet, func(r *Req[contract.DocumentParams, none, none]) (contract.ExternalDocumentDetail, error) {
		return core.GetDocument(r.Call.R.Context(), r.Ctx, r.User.ID, r.Params.Provider, r.Params.ExternalID)
	})
	bind(contract.OpDocumentsPreview, func(r *Req[contract.DocumentParams, none, none]) (contract.Binary, error) {
		return sendDocumentFile(r, "preview", false)
	})
	bind(contract.OpDocumentsThumb, func(r *Req[contract.DocumentParams, none, none]) (contract.Binary, error) {
		return sendDocumentFile(r, "thumb", false)
	})
	bind(contract.OpDocumentsDownload, func(r *Req[contract.DocumentParams, contract.DownloadQuery, none]) (contract.Binary, error) {
		return sendDocumentFile(r, "download", r.Query.Original != nil && *r.Query.Original)
	})

	bind(contract.OpDocumentLinksList, func(r *Req[none, contract.ListDocumentLinksQuery, none]) (contract.Page[contract.DocumentLink], error) {
		return core.ListDocumentLinks(r.Ctx, r.User.ID, r.Query)
	})
	bind(contract.OpDocumentLinksCreate, func(r *Req[none, none, contract.CreateDocumentLinkRequest]) (contract.DocumentLink, error) {
		if err := requirePageScope(r.Principal, r.Body.OwnerType); err != nil {
			return contract.DocumentLink{}, err
		}
		return core.CreateDocumentLink(r.Call.R.Context(), r.Ctx, r.User.ID, r.Body)
	})
	bind(contract.OpDocumentLinksDelete, func(r *Req[contract.IDParams, none, none]) (none, error) {
		ownerType, err := core.DocumentLinkOwnerType(r.Ctx, r.Params.ID)
		if err == nil {
			err = requirePageScope(r.Principal, ownerType)
		}
		if err != nil {
			return none{}, err
		}
		return none{}, core.DeleteDocumentLink(r.Ctx, r.Params.ID)
	})

	bind(contract.OpAttachmentsPushToDocuments, func(r *Req[contract.IDParams, none, contract.PushToDocumentsRequest]) (contract.DocumentUpload, error) {
		// The new document is linked to the attachment's owner, so a page owner needs `docs:write`.
		ownerType, err := core.AttachmentOwnerType(r.Ctx, r.Params.ID)
		if err == nil {
			err = requirePageScope(r.Principal, ownerType)
		}
		if err != nil {
			return contract.DocumentUpload{}, err
		}
		return core.PushAttachment(r.Ctx, r.User.ID, r.Params.ID, r.Body)
	})
	bind(contract.OpDocumentUploadsGet, func(r *Req[contract.DocumentUploadParams, none, none]) (contract.DocumentUpload, error) {
		return core.GetDocumentUpload(r.Ctx, r.User.ID, r.Params.JobID)
	})
}
