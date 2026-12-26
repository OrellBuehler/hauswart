package files

import (
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// ModelMime is the type of a vehicle's 3D model (a binary glTF): stored with PutChecked, never an attachment.
const ModelMime = "model/gltf-binary"

const baseCSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"

// Served is a stored file, or something made from one, to be sent.
//
// Only the allowed types are sent as what they are; anything else goes as application/octet-stream and as an
// attachment (a 3D model keeps its type and is an attachment too). Images and PDFs are shown inline; PDFs are not
// sandboxed because the built-in viewers of browsers refuse such documents.
type Served struct {
	Mime, Filename string
	// Disposition is inline or attachment.
	Disposition string
	// ETag is quoted; with one, a matching If-None-Match is answered with 304.
	ETag string
	// Cache is "" for immutable (a file never changes), "no-cache" (asked about every time) or "no-store".
	Cache string
	// Path is the file to send, else Body.
	Path string
	Body []byte
}

func matchesETag(header, etag string) bool {
	if strings.TrimSpace(header) == "*" {
		return true
	}
	for part := range strings.SplitSeq(header, ",") {
		if strings.TrimPrefix(strings.TrimSpace(part), "W/") == etag {
			return true
		}
	}
	return false
}

// DefaultDisposition is inline for the types a browser shows.
func DefaultDisposition(mime string) string {
	if IsAllowedMime(mime) {
		return "inline"
	}
	return "attachment"
}

// Answer is the file as the answer to r.
func Answer(r *http.Request, s Served) (contract.Binary, error) {
	mime, disposition := s.Mime, s.Disposition
	if !IsAllowedMime(mime) {
		disposition = "attachment"
		if mime != ModelMime {
			mime = "application/octet-stream"
		}
	}
	csp := baseCSP + "; sandbox"
	if disposition == "inline" {
		csp = baseCSP + "; frame-ancestors 'self'"
		if mime != "application/pdf" {
			csp += "; sandbox"
		}
	}
	cache := "private, max-age=31536000, immutable"
	switch s.Cache {
	case "no-store":
		cache = "no-store"
	case "no-cache":
		cache = "private, no-cache"
	}
	h := http.Header{}
	h.Set("Content-Type", mime)
	h.Set("Content-Disposition", ContentDisposition(disposition, s.Filename))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", csp)
	h.Set("Cache-Control", cache)
	if s.ETag != "" {
		h.Set("ETag", s.ETag)
		if given := r.Header.Get("If-None-Match"); given != "" && matchesETag(given, s.ETag) {
			h.Del("Content-Type")
			h.Del("Content-Disposition")
			return contract.Binary{Status: http.StatusNotModified, Header: h}, nil
		}
	}
	size := int64(len(s.Body))
	if s.Path != "" {
		info, err := os.Stat(s.Path)
		if err != nil {
			return contract.Binary{}, err
		}
		size = info.Size()
	}
	h.Set("Content-Length", strconv.FormatInt(size, 10))
	return contract.Binary{Status: http.StatusOK, Header: h, Body: s.Body, File: s.Path}, nil
}

// byteRange reads a Range header: one range of bytes. ok is false for anything else, which gets the whole file;
// length 0 is a range outside of the file.
func byteRange(header string, size int64) (start, length int64, ok bool) {
	spec, found := strings.CutPrefix(header, "bytes=")
	from, to, dash := strings.Cut(strings.TrimSpace(spec), "-")
	if !found || !dash {
		return 0, 0, false
	}
	number := func(s string) (int64, bool) {
		n, err := strconv.ParseUint(s, 10, 62)
		return int64(n), err == nil
	}
	if from == "" {
		n, valid := number(to)
		if !valid {
			return 0, 0, false
		}
		n = min(n, size)
		return size - n, n, true
	}
	start, valid := number(from)
	if !valid {
		return 0, 0, false
	}
	end := size - 1
	if to != "" {
		if end, valid = number(to); !valid || end < start {
			return 0, 0, false
		}
		end = min(end, size-1)
	}
	return start, max(0, end-start+1), true
}

// Send writes the file of an answer, or the part of it a GET asked for. The headers of the answer are already set.
func Send(w http.ResponseWriter, r *http.Request, status int, path string) error {
	h := w.Header()
	f, err := os.Open(path)
	if err != nil {
		h.Del("Content-Length")
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		h.Del("Content-Length")
		return err
	}
	size, length := info.Size(), info.Size()
	if header := r.Header.Get("Range"); header != "" && status == http.StatusOK && r.Method == http.MethodGet {
		if start, n, ok := byteRange(header, size); ok {
			h.Set("Accept-Ranges", "bytes")
			if n == 0 {
				h.Set("Content-Range", "bytes */"+strconv.FormatInt(size, 10))
				h.Set("Content-Length", "0")
				w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
				return nil
			}
			h.Set("Content-Range", "bytes "+strconv.FormatInt(start, 10)+"-"+strconv.FormatInt(start+n-1, 10)+"/"+
				strconv.FormatInt(size, 10))
			if _, err := f.Seek(start, io.SeekStart); err != nil {
				return err
			}
			length, status = n, http.StatusPartialContent
		}
	}
	h.Set("Content-Length", strconv.FormatInt(length, 10))
	w.WriteHeader(status)
	if r.Method == http.MethodHead {
		return nil
	}
	// Past this point the answer is under way: a failure (mostly a client that has gone) can only be logged.
	if _, err := io.CopyN(w, f, length); err != nil {
		logs.Info("files.send_cut_short", "name", logs.Kind(err))
	}
	return nil
}
