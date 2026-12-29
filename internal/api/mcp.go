package api

import (
	"bytes"
	"encoding/json/jsontext"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/mcp"
)

func init() {
	// The body as it was sent: the MCP server reads the message itself.
	bind(contract.Endpoint[none, none, jsontext.Value, contract.Binary]{Meta: contract.OpMCP.Meta}, serveMCP)
}

// innerRouter answers the calls of the MCP tools.
var innerRouter = sync.OnceValue(NewRouter)

// serveMCP is the MCP server over Streamable HTTP, stateless: every request gets its own server, which calls this API
// with the caller's own token, so scopes, the rate limit and the attribution of completions are the token's. A GET or
// DELETE has no operation and is answered with 405: there are no streams to open and no sessions to end.
func serveMCP(r *Req[none, none, jsontext.Value]) (out contract.Binary, _ error) {
	req := r.Call.R
	// Programs send no Origin; a browser on another site does (DNS rebinding).
	if len(req.Header.Values("Origin")) > 0 && req.Header.Get("Origin") != r.Call.Origin() {
		return out, app.NewError(contract.ErrorCodeCsrfFailed, "Cross-origin request rejected")
	}
	household, err := core.ReadHousehold(r.Ctx)
	if err != nil {
		return out, err
	}
	server, err := mcp.New(mcp.Options{
		Do:        inProcess(r.Call),
		Token:     strings.Fields(req.Header.Get("Authorization"))[1],
		Me:        wireUser(r.Principal.User),
		Scopes:    r.Principal.Scopes,
		Household: household,
		Version:   config.Version,
	})
	if err != nil {
		return out, err
	}
	status, answer, refusal := server.Post(req.Context(), req.Header, r.Body)
	if refusal != "" {
		return out, app.Invalid(refusal).WithStatus(status)
	}
	out.Status = status
	if status == http.StatusOK {
		out.Header, out.Body = http.Header{"Content-Type": {"application/json"}}, answer
	}
	return out, nil
}

// inProcess hands a request of a tool to the API itself, without a socket. It reaches the API as the caller did: from
// the same address, under the same origin.
func inProcess(outer *Call) mcp.Do {
	return func(req *http.Request) (*http.Response, error) {
		req.Host, req.RemoteAddr = outer.R.Host, outer.R.RemoteAddr
		for _, name := range []string{outer.settings.addressHeader, outer.settings.protocolHeader, outer.settings.hostHeader} {
			if values := outer.R.Header.Values(name); name != "" && len(values) > 0 {
				req.Header[http.CanonicalHeaderKey(name)] = values
			}
		}
		if req.Body == nil {
			req.Body = http.NoBody
		}
		w := &recorder{header: http.Header{}, status: http.StatusOK}
		call, err := Identify(w, req, outer.settings)
		if err != nil {
			return nil, err
		}
		call.assistant = true
		innerRouter().Serve(call)
		return &http.Response{StatusCode: w.status, Header: w.header, Body: io.NopCloser(&w.body)}, nil
	}
}

// recorder keeps the answer of an inner request.
type recorder struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (w *recorder) Header() http.Header         { return w.header }
func (w *recorder) WriteHeader(status int)      { w.status = status }
func (w *recorder) Write(p []byte) (int, error) { return w.body.Write(p) }
