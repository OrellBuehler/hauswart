package core

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/row"
)

// FilePreview is a stored file as an assistant reads it.
type FilePreview struct {
	Bytes          []byte
	Mime, Filename string
	ETag           string
	// Scaled says whether an image was scaled down (the bytes are not the stored ones).
	Scaled bool
	// PageCount is the pages of the whole stored PDF; nil for an image and for a PDF that cannot be opened.
	PageCount *int
}

// previewOfImage is the image as stored when it fits, else scaled down and as JPEG. A file without dimensions is sent
// as stored.
func previewOfImage(a row.Attachment, data []byte) (FilePreview, error) {
	out := FilePreview{Bytes: data, Mime: a.Mime, Filename: a.Filename, ETag: `"` + a.Sha256 + `"`}
	if a.Width == nil || a.Height == nil {
		return out, nil
	}
	image, err := files.PreviewImage(data, a.Mime, int(*a.Width), int(*a.Height), contract.AttachmentPreviewMaxSide,
		contract.AttachmentPreviewMaxBytes)
	if err != nil {
		return FilePreview{}, fileError(err)
	}
	if image.Scaled {
		out.Bytes, out.Mime, out.Scaled = image.Bytes, image.Mime, true
		out.Filename = files.WithExtension(a.Filename, "jpg", "jpeg")
		out.ETag = `"` + a.Sha256 + `-preview"`
	}
	return out, nil
}

var pageRange = regexp.MustCompile(`^([1-9]\d{0,3})(?:-([1-9]\d{0,3}))?$`)

// parsePageRange reads `3` or `3-8`; ok is false for anything else and for more than 20 pages.
func parsePageRange(pages string) (first, last int, ok bool) {
	m := pageRange.FindStringSubmatch(strings.TrimSpace(pages))
	if m == nil {
		return 0, 0, false
	}
	first, _ = strconv.Atoi(m[1])
	last = first
	if m[2] != "" {
		last, _ = strconv.Atoi(m[2])
	}
	if last < first || last-first+1 > contract.AttachmentPreviewMaxPages {
		return 0, 0, false
	}
	return first, last, true
}

func previewRefusal(code, message string, extra map[string]any) error {
	details := map[string]any{"code": code}
	for k, v := range extra {
		details[k] = v
	}
	return app.Invalid(message).With(details)
}

func unreadablePDF(message string) error {
	return previewRefusal(contract.PreviewErrorCodeUnreadable, message, nil)
}

func pagesField(message string, extra map[string]any) error {
	e := app.InvalidIn("query", "pages", message)
	for k, v := range extra {
		e.Details.(map[string]any)[k] = v
	}
	return e
}

// previewOfPdf is, with pages, a PDF of just those pages; without, the file as stored when it is at most 4 MiB, else a
// 400 that says how many pages it has. A PDF that cannot be opened is a 400 for a page request; a small one is still
// sent whole, without a page count.
func previewOfPdf(ctx context.Context, a row.Attachment, data []byte, pages *string) (FilePreview, error) {
	out := FilePreview{Bytes: data, Mime: a.Mime, Filename: a.Filename, ETag: `"` + a.Sha256 + `"`}
	if pages == nil && len(data) <= contract.AttachmentPDFReadMaxBytes {
		read, err := files.ReadPDF(ctx, data, 0, 0)
		var broken *files.PDFError
		if err != nil && !errors.As(err, &broken) && !errors.Is(err, files.ErrPDFBusy) {
			return FilePreview{}, err
		}
		if err == nil {
			out.PageCount = &read.PageCount
		}
		return out, nil
	}
	first, last, ranged := 0, 0, false
	if pages != nil {
		first, last, ranged = parsePageRange(*pages)
	}
	read, err := files.ReadPDF(ctx, data, first, last)
	var broken *files.PDFError
	switch {
	case errors.Is(err, files.ErrPDFBusy):
		return FilePreview{}, app.NewError(contract.ErrorCodeInternal, "Too many PDFs are being read, try again").
			WithStatus(http.StatusServiceUnavailable).With(map[string]any{"code": "unavailable"})
	case errors.As(err, &broken):
		return FilePreview{}, unreadablePDF(
			"The PDF cannot be opened (it may be encrypted, damaged or too complex to read), so no pages can be taken from it.")
	case err != nil:
		return FilePreview{}, err
	case pages == nil:
		return FilePreview{}, previewRefusal(contract.PreviewErrorCodeTooLarge,
			fmt.Sprintf("The PDF is too large to read at once (%d bytes, more than %d); it has %d pages. Ask for a range of "+
				"at most 20 pages with pages, for example 1-20.", len(data), contract.AttachmentPDFReadMaxBytes, read.PageCount),
			map[string]any{"pageCount": read.PageCount})
	case !ranged:
		return FilePreview{}, pagesField("Give a page or a range of at most 20 pages", nil)
	case last > read.PageCount:
		return FilePreview{}, pagesField(fmt.Sprintf("The PDF has %d pages", read.PageCount),
			map[string]any{"code": contract.PreviewErrorCodeOutOfRange, "pageCount": read.PageCount})
	case read.Pages == nil:
		return FilePreview{}, unreadablePDF("The pages cannot be copied out of this PDF; it may be damaged.")
	}
	stem := a.Filename
	if len(stem) >= 4 && strings.EqualFold(stem[len(stem)-4:], ".pdf") {
		stem = stem[:len(stem)-4]
	}
	label := strconv.Itoa(first)
	if last != first {
		label += "-" + strconv.Itoa(last)
	}
	return FilePreview{
		Bytes:     read.Pages,
		Mime:      "application/pdf",
		Filename:  stem + "-pages-" + label + ".pdf",
		ETag:      `"` + a.Sha256 + "-pages-" + label + `"`,
		PageCount: &read.PageCount,
	}, nil
}

// AttachmentPreview is the file of an attachment as an assistant reads it: an image of a size it can take in, a PDF
// whole or a range of its pages.
func AttachmentPreview(ctx context.Context, c *app.Ctx, id string, pages *string) (FilePreview, error) {
	a, err := getAttachment(c, id)
	if err != nil {
		return FilePreview{}, err
	}
	path, err := storedPath(a, "content")
	if err != nil {
		return FilePreview{}, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return FilePreview{}, err
	}
	if a.Mime == "application/pdf" {
		return previewOfPdf(ctx, a, data, pages)
	}
	if pages != nil {
		return FilePreview{}, pagesField("Only a PDF has pages", map[string]any{"code": contract.PreviewErrorCodeNotAPDF})
	}
	return previewOfImage(a, data)
}
