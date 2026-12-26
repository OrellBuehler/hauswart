// Package files is the file store of the attachments port; until it is there, these are stand-ins for what is used.
package files

import (
	"net/http"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// Served is a stored file to be sent.
type Served struct {
	Mime, Filename string
	// Disposition is inline or attachment.
	Disposition string
	ETag        string
	// Cache is "" for immutable, "no-cache" or "no-store".
	Cache string
	Path  string
	Body  []byte
}

// DefaultDisposition is inline for the types a browser shows.
func DefaultDisposition(mime string) string { panic("not ported: files/serve.ts defaultDisposition") }

// Answer is the file as the answer to r.
func Answer(r *http.Request, s Served) (contract.Binary, error) {
	panic("not ported: files/serve.ts fileResponse")
}

// Send writes the file of an answer, or the part of it a GET asked for. The headers of the answer are already set.
func Send(w http.ResponseWriter, r *http.Request, status int, path string) error {
	panic("not ported: files/serve.ts fileResponse")
}
