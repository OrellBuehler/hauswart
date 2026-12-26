package core

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/netguard"
)

// urlFilename is the last part of the path, decoded; the store makes it safe and gives it the right extension.
func urlFilename(u *url.URL) string {
	segments := strings.FieldsFunc(u.EscapedPath(), func(r rune) bool { return r == '/' })
	if len(segments) == 0 {
		return "download"
	}
	segment := segments[len(segments)-1]
	// A malformed percent sequence: the raw segment is still a usable name.
	if decoded, err := url.PathUnescape(segment); err == nil {
		segment = decoded
	}
	if segment == "" {
		return "download"
	}
	return segment
}

// AttachFromURL downloads the file at the address and attaches it as an upload would be. The owner is checked first (a
// missing one costs no request); only the code of a failure is logged, never the address.
func AttachFromURL(ctx context.Context, c *app.Ctx, input contract.AttachFromURLRequest, uploadedBy *string) (contract.Attachment, error) {
	if err := assertAttachmentOwner(c, input.OwnerType, input.OwnerID); err != nil {
		return contract.Attachment{}, err
	}
	data, final, err := netguard.Fetch{
		MaxBytes:  files.MaxBytes,
		Accept:    "image/jpeg, image/png, image/webp, application/pdf, */*;q=0.1",
		UserAgent: "hauswart/" + config.Version,
	}.Get(ctx, input.URL)
	if failed, ok := errors.AsType[*netguard.FetchError](err); ok {
		details := map[string]any{"code": failed.Code}
		if failed.Status != 0 {
			details["status"] = failed.Status
			logs.Warn("attachments.from_url_failed", "code", failed.Code, "status", failed.Status)
		} else {
			logs.Warn("attachments.from_url_failed", "code", failed.Code)
		}
		return contract.Attachment{}, app.InvalidFieldWith("url", failed.Message, details)
	}
	if err != nil {
		return contract.Attachment{}, err
	}
	return UploadAttachment(c, NewAttachment{
		Bytes: data, Filename: urlFilename(final), OwnerType: input.OwnerType, OwnerID: input.OwnerID,
		Caption: input.Caption, GuestVisible: input.GuestVisible != nil && *input.GuestVisible, UploadedBy: uploadedBy,
	})
}
