package web

import (
	"io"
	"net/http"
	"time"

	"github.com/orellbuehler/hauswart/internal/logs"
)

// patience is how long a client may send nothing while the server waits for the rest of its request.
const patience = 30 * time.Second

// NewHTTPServer serves handler and hangs up on clients that go silent. A slow one is fine as long as it goes on sending.
func NewHTTPServer(handler http.Handler) *http.Server {
	return &http.Server{Handler: hangUp(handler, patience), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute}
}

// hangUp limits how long a request body may stand still: http.Server only has a limit for all of it, which would end long
// uploads.
func hangUp(next http.Handler, after time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body == nil || r.Body == http.NoBody {
			next.ServeHTTP(w, r)
			return
		}
		body := &timedBody{ReadCloser: r.Body, connection: http.NewResponseController(w), after: after}
		// For a body that nobody reads: the server does it before it answers.
		if err := body.connection.SetReadDeadline(time.Now().Add(after)); err != nil {
			logs.Error("server.no_deadline", err)
		}
		// A copy, because the server looks at the body of its own request.
		timed := *r
		timed.Body = body
		next.ServeHTTP(w, &timed)
	})
}

type timedBody struct {
	io.ReadCloser
	connection *http.ResponseController
	after      time.Duration
}

func (b *timedBody) Read(p []byte) (int, error) {
	if err := b.connection.SetReadDeadline(time.Now().Add(b.after)); err != nil {
		return 0, err
	}
	n, err := b.ReadCloser.Read(p)
	if err == io.EOF {
		// From here on the server reads only to notice that the client is gone, which must not happen by itself.
		if err := b.connection.SetReadDeadline(time.Time{}); err != nil {
			return n, err
		}
	}
	return n, err
}
