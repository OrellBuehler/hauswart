package files

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"io"
	"regexp"
	"strconv"
	"time"

	"github.com/orellbuehler/hauswart/internal/files/pdf"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/process"
)

// A PDF is read in a process of its own: a hostile file (a page tree that lists the same child many times, a deflate
// bomb in an object stream) could else take all the time and memory there is.

// pdfLimits: a manual of 25 MiB opens in well under a second; the output holds pages cut out of such a file.
var pdfLimits = process.Limits{
	Timeout: 8 * time.Second,
	CPU:     10 * time.Second,
	RSS:     768 << 20,
	Data:    3 << 30,
	Output:  40 << 20,
}

var pdfRunner = process.NewRunner("pdf", pdfLimits, 2, 8)

func init() { process.Register("pdf", pdfJob) }

// pdfAnswer is the first line of what the job writes; the pages follow it.
type pdfAnswer struct {
	OK        bool   `json:"ok"`
	PageCount int    `json:"pageCount,omitzero"`
	Pages     bool   `json:"pages,omitzero"`
	Code      string `json:"code,omitzero"`
	Failure   string `json:"failure,omitzero"`
}

// pdfJob reads a PDF from stdin; with the arguments first and last it cuts those pages out.
func pdfJob(stdin io.Reader, stdout io.Writer, args []string) error {
	data, err := io.ReadAll(stdin)
	if err != nil {
		return err
	}
	var first, last int
	if len(args) == 2 {
		if first, err = strconv.Atoi(args[0]); err != nil {
			return err
		}
		if last, err = strconv.Atoi(args[1]); err != nil {
			return err
		}
	}
	answer := pdfAnswer{OK: true}
	var pages []byte
	doc, err := pdf.Open(data)
	if err == nil {
		answer.PageCount = doc.PageCount()
		if first > 0 && last <= doc.PageCount() {
			pages, err = doc.Extract(first, last)
			answer.Pages = err == nil
		}
	}
	if err != nil {
		answer = pdfAnswer{Code: "unreadable", Failure: "Unknown"}
		if refused, ok := errors.AsType[*pdf.Error](err); ok {
			answer.Failure = refused.Kind
		}
		if errors.Is(err, pdf.ErrTooMuchData) {
			answer = pdfAnswer{Code: "memory"}
		}
	}
	if err := json.MarshalWrite(stdout, answer); err != nil {
		return err
	}
	if _, err := stdout.Write([]byte{'\n'}); err != nil {
		return err
	}
	_, err = stdout.Write(pages)
	return err
}

// PDFError is a PDF that cannot be opened: invalid (the file), timeout, memory (too heavy) or failed (the process).
type PDFError struct{ Reason string }

func (e *PDFError) Error() string { return "the PDF cannot be opened: " + e.Reason }

// ErrPDFBusy: there is no place for another job.
var ErrPDFBusy = errors.New("too many PDFs are being read")

// PDFRead is what was read of a PDF.
type PDFRead struct {
	// PageCount is that of the whole file.
	PageCount int
	// Pages is a PDF of the pages asked for, nil when none were asked for or the range reaches past the end.
	Pages []byte
}

var pdfToken = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)

func unreadable(reason, failure string) error {
	fields := []any{"reason", reason}
	if pdfToken.MatchString(failure) {
		fields = append(fields, "error", failure)
	}
	logs.Warn("files.pdf_unreadable", fields...)
	return &PDFError{reason}
}

// ReadPDF counts the pages and, with first from 1, cuts out the pages first to last. The error is a *PDFError,
// ErrPDFBusy or the context's.
func ReadPDF(ctx context.Context, data []byte, first, last int) (PDFRead, error) {
	var args []string
	if first > 0 {
		args = []string{strconv.Itoa(first), strconv.Itoa(last)}
	}
	out, err := pdfRunner.Run(ctx, data, args...)
	if ended, ok := errors.AsType[*process.Error](err); ok {
		if ended.Failure == process.Busy {
			return PDFRead{}, ErrPDFBusy
		}
		return PDFRead{}, unreadable(ended.Failure, "")
	}
	if err != nil {
		return PDFRead{}, err
	}
	head, body, found := bytes.Cut(out, []byte{'\n'})
	var answer pdfAnswer
	if !found || json.Unmarshal(head, &answer) != nil || answer.OK && answer.PageCount < 1 {
		return PDFRead{}, unreadable(process.Failed, "")
	}
	if !answer.OK {
		if answer.Code == "memory" {
			return PDFRead{}, unreadable(process.Memory, answer.Failure)
		}
		return PDFRead{}, unreadable("invalid", answer.Failure)
	}
	read := PDFRead{PageCount: answer.PageCount}
	if answer.Pages {
		read.Pages = body
	}
	return read, nil
}
