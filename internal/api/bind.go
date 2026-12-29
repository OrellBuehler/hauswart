// Package api is the HTTP side of the versioned API: who may call an operation, what it takes, and how it answers. The
// operations themselves are in the files next to this one, one per area, and call the services.
package api

import (
	"bytes"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	jsonType = "application/json;charset=utf-8"
	// The widest request sends nine parts, each once.
	maxMultipartParts = 32
)

var (
	jsonTypeRE      = regexp.MustCompile(`(?i)^application/json\s*(;|$)`)
	multipartTypeRE = regexp.MustCompile(`(?i)^multipart/form-data\s*(;|$)`)
)

// Req is a request whose caller may make it and whose parts fit their schemas.
type Req[P, Q, B any] struct {
	*app.Ctx
	Params P
	Query  Q
	Body   B
	Call   *Call

	status int
}

// Status answers with another status than the registry's, e.g. 202.
func (r *Req[P, Q, B]) Status(status int) { r.status = status }

// JSON answers.
type answer struct {
	status int
	body   []byte
	binary *contract.Binary
}

type route struct {
	meta  *contract.Meta
	serve func(*Call)
}

var routes = map[string]route{}

func bind[P, Q, B, R any](e contract.Endpoint[P, Q, B, R], handler func(*Req[P, Q, B]) (R, error)) {
	if _, twice := routes[e.ID]; twice {
		panic("bound twice: " + e.ID)
	}
	routes[e.ID] = route{e.Meta, func(call *Call) {
		out, err := run(e, handler, call)
		if err != nil {
			call.fail(e.ID, err)
			return
		}
		call.send(out)
	}}
}

func run[P, Q, B, R any](e contract.Endpoint[P, Q, B, R], handler func(*Req[P, Q, B]) (R, error), call *Call) (out *answer, err error) {
	if err := call.admit(e.Meta); err != nil {
		return nil, err
	}
	in, err := call.parse(e.Meta)
	if err != nil {
		return nil, err
	}
	r := &Req[P, Q, B]{Ctx: app.New(db.Current().Session(), clock.Now()), Call: call, status: e.Status}
	if call.Principal != nil {
		r.Principal, r.User = call.Principal, &call.Principal.User
	}
	r.DB.Origin = call.origin()
	if err := errors.Join(schema.Decode(in.params, &r.Params), schema.Decode(in.query, &r.Query), schema.Decode(in.body, &r.Body)); err != nil {
		return nil, fmt.Errorf("decoding the request of %s: %w", e.ID, err)
	}
	claim, replay, err := claimRequest(r.Ctx, e.Meta, call, in)
	if err != nil || replay != nil {
		return replay, err
	}
	defer func() {
		// A refused request spends no key; one that panics neither.
		if out == nil {
			claim.release(e.ID)
		}
	}()
	result, err := handler(r)
	if err != nil {
		return nil, err
	}
	if b, ok := any(result).(contract.Binary); ok {
		return &answer{status: b.Status, binary: &b}, nil
	}
	out = &answer{status: r.status}
	if out.status != http.StatusNoContent {
		if out.body, err = json.Marshal(result); err != nil {
			out = nil
			return nil, fmt.Errorf("encoding the answer of %s: %w", e.ID, err)
		}
	}
	claim.complete(e.ID, out)
	return out, nil
}

// origin is who the activity log names for what the request changes.
func (c *Call) origin() *db.Origin {
	o := &db.Origin{Source: contract.ActivitySourceWeb, Batch: db.NewID()}
	if c.Principal == nil {
		return o
	}
	o.UserID = &c.Principal.User.ID
	if token := c.Principal.Token; token != nil {
		o.TokenName = &token.Name
		switch {
		case c.assistant || token.Kind == contract.TokenKindMCP:
			o.Source = contract.ActivitySourceAssistant
		case token.Kind == contract.TokenKindMobile:
			o.Source = contract.ActivitySourceApp
		case token.Kind == contract.TokenKindHA:
			o.Source = contract.ActivitySourceHA
		default:
			o.Source = contract.ActivitySourceAPI
		}
	}
	return o
}

func safe(method string) bool { return method == http.MethodGet || method == http.MethodHead }

// admit checks the rate limits, the credential and its scopes, and where a browser's request comes from.
func (c *Call) admit(e *contract.Meta) error {
	p := c.Principal
	if e.Auth == contract.AuthPublic && !safe(c.R.Method) {
		if err := auth.PublicRequests.Hit(c.Address()); err != nil {
			return err
		}
	}
	if p != nil && p.Token != nil {
		if err := auth.TokenRequests.Hit(p.Token.ID); err != nil {
			return err
		}
	}
	if e.Auth != contract.AuthPublic {
		if p == nil {
			return app.NewError(contract.ErrorCodeUnauthenticated, "Authentication required")
		}
		if e.Auth == contract.AuthSession && p.Session == nil {
			return app.Forbidden("This endpoint requires a browser session")
		}
		if e.Auth == contract.AuthBearer && p.Token == nil {
			return app.Forbidden("This endpoint requires an API token")
		}
		if err := p.RequireScopes(e.Scopes...); err != nil {
			return err
		}
	}
	return c.checkCSRF(e)
}

// checkCSRF: browsers send cookies on cross-site requests, bearer tokens they do not. So a state-changing request with a
// cookie (or one that sets it) must carry the app's own Origin and a body a cross-site form cannot send.
func (c *Call) checkCSRF(e *contract.Meta) error {
	if safe(c.R.Method) || (c.Principal == nil || c.Principal.Session == nil) && !e.SetsSession {
		return nil
	}
	if c.R.Header.Get("Origin") != c.Origin() {
		return app.NewError(contract.ErrorCodeCsrfFailed, "Cross-origin request rejected")
	}
	contentType := c.R.Header.Get("Content-Type")
	var accepted bool
	switch {
	case e.Body == nil:
		accepted = contentType == "" || jsonTypeRE.MatchString(contentType)
	case e.Multipart:
		accepted = multipartTypeRE.MatchString(contentType)
	default:
		accepted = jsonTypeRE.MatchString(contentType)
	}
	if !accepted {
		return app.NewError(contract.ErrorCodeCsrfFailed, "Unsupported content type")
	}
	return nil
}

type input struct {
	params, query, body any
	// rawBody is the body as it arrived, before the schema parsed it.
	rawBody any
}

func (c *Call) parse(e *contract.Meta) (*input, error) {
	in := &input{params: schema.NewObj(), query: schema.NewObj()}
	issues := map[string]any{}
	check := func(source string, s *schema.S, raw any) any {
		if s == nil {
			return schema.Undefined
		}
		v, found := s.Parse(raw)
		if len(found) > 0 {
			issues[source] = schema.Flatten(found)
		}
		return v
	}
	params := schema.NewObj()
	for _, m := range pathParamRE.FindAllStringSubmatch(e.Path, -1) {
		params.Set(m[1], c.R.PathValue(m[1]))
	}
	in.params = check("params", e.Params, params)
	in.query = check("query", e.Query, grouped(parseQuery(c.R.URL.RawQuery)))
	// Body last: a malformed or oversized one is reported even if the params are wrong too.
	if e.Body != nil {
		raw, err := c.readBody(e)
		if err != nil {
			return nil, err
		}
		in.rawBody = raw
		in.body = check("body", e.Body, raw)
	} else {
		in.rawBody, in.body = schema.Undefined, schema.Undefined
	}
	if len(issues) > 0 {
		return nil, app.Invalid("Invalid request").With(issues)
	}
	return in, nil
}

var pathParamRE = regexp.MustCompile(`\{(\w+)\}`)

type pair struct {
	key   string
	value any
}

// parseQuery reads a query as URLSearchParams does: nothing is an error.
func parseQuery(raw string) []pair {
	var out []pair
	for part := range strings.SplitSeq(raw, "&") {
		if part == "" {
			continue
		}
		key, value, _ := strings.Cut(part, "=")
		out = append(out, pair{formDecode(key), formDecode(value)})
	}
	return out
}

func formDecode(s string) string {
	s = strings.ReplaceAll(s, "+", " ")
	if out, err := url.PathUnescape(s); err == nil {
		return strings.ToValidUTF8(out, "\uFFFD")
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			if n, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
				b.WriteByte(byte(n))
				i += 2
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return strings.ToValidUTF8(b.String(), "\uFFFD")
}

// grouped is the entries by key: one value as it is, a repeated key as the list of its values.
func grouped(entries []pair) *schema.Obj {
	lists := map[string][]any{}
	o := schema.NewObj()
	for _, e := range entries {
		lists[e.key] = append(lists[e.key], e.value)
		if list := lists[e.key]; len(list) > 1 {
			o.Set(e.key, list)
		} else {
			o.Set(e.key, e.value)
		}
	}
	return o
}

func tooLarge(e *contract.Meta) error {
	err := app.Invalid("Request body too large").WithStatus(http.StatusRequestEntityTooLarge)
	if e.TooLargeDetails != nil {
		err.Details = e.TooLargeDetails
	}
	return err
}

func (c *Call) readBytes(e *contract.Meta) ([]byte, error) {
	if c.R.ContentLength > e.MaxBodyBytes {
		return nil, tooLarge(e)
	}
	var b bytes.Buffer
	if c.R.ContentLength > 0 {
		b.Grow(int(c.R.ContentLength))
	}
	n, err := io.Copy(&b, io.LimitReader(c.R.Body, e.MaxBodyBytes+1))
	if err != nil {
		return nil, app.Invalid("Request body could not be read")
	}
	if n > e.MaxBodyBytes {
		return nil, tooLarge(e)
	}
	return b.Bytes(), nil
}

func (c *Call) readBody(e *contract.Meta) (any, error) {
	contentType := c.R.Header.Get("Content-Type")
	if e.Multipart {
		if !multipartTypeRE.MatchString(contentType) {
			return nil, app.Invalid("Expected multipart/form-data").WithStatus(http.StatusUnsupportedMediaType)
		}
		raw, err := c.readBytes(e)
		if err != nil {
			return nil, err
		}
		return parseMultipart(raw, contentType)
	}
	if !jsonTypeRE.MatchString(contentType) {
		return nil, app.Invalid("Expected application/json").WithStatus(http.StatusUnsupportedMediaType)
	}
	raw, err := c.readBytes(e)
	if err != nil {
		return nil, err
	}
	if schema.Trim(string(raw)) == "" {
		return nil, app.Invalid("Request body is required")
	}
	body, err := schema.ParseJSON(raw)
	if err != nil {
		return nil, app.Invalid("Body is not valid JSON")
	}
	return body, nil
}

func parseMultipart(raw []byte, contentType string) (any, error) {
	invalid := app.Invalid("Body is not valid multipart/form-data")
	_, params, err := mime.ParseMediaType(contentType)
	if err != nil || params["boundary"] == "" {
		return nil, invalid
	}
	reader := multipart.NewReader(bytes.NewReader(raw), params["boundary"])
	var entries []pair
	for {
		part, err := reader.NextRawPart()
		if errors.Is(err, io.EOF) {
			return grouped(entries), nil
		}
		if err != nil || part.FormName() == "" {
			return nil, invalid
		}
		if len(entries) == maxMultipartParts {
			return nil, app.Invalid(fmt.Sprintf("A multipart body has at most %d parts", maxMultipartParts))
		}
		content, err := io.ReadAll(part)
		if err != nil {
			return nil, invalid
		}
		_, disposition, err := mime.ParseMediaType(part.Header.Get("Content-Disposition"))
		if err != nil {
			return nil, invalid
		}
		if name, isFile := disposition["filename"]; isFile {
			kind := part.Header.Get("Content-Type")
			if kind == "" {
				kind = "application/octet-stream"
			}
			entries = append(entries, pair{part.FormName(), &schema.File{Name: name, Type: kind, Bytes: content}})
			continue
		}
		entries = append(entries, pair{part.FormName(), strings.ToValidUTF8(string(content), "\uFFFD")})
	}
}

func (c *Call) send(a *answer) {
	h := c.W.Header()
	if a.binary != nil {
		b := a.binary
		for k, v := range b.Header {
			h[k] = slices.Clone(v)
		}
		if h.Get("Cache-Control") == "" {
			h.Set("Cache-Control", "no-store")
		}
		if b.File != "" {
			if err := files.Send(c.W, c.R, b.Status, b.File); err != nil {
				c.fail("files.send", err)
			}
			return
		}
		if b.Stream != nil {
			defer b.Stream.Close()
			c.W.WriteHeader(b.Status)
			if _, err := io.Copy(c.W, b.Stream); err != nil {
				if c.R.Context().Err() == nil {
					logs.Error("api.stream_failed", err)
				}
				// The status is out already: dropping the connection tells the client that the file is not whole.
				panic(http.ErrAbortHandler)
			}
			return
		}
		c.W.WriteHeader(b.Status)
		c.W.Write(b.Body)
		return
	}
	h.Set("Cache-Control", "no-store")
	if a.status != http.StatusNoContent {
		h.Set("Content-Type", jsonType)
	}
	c.W.WriteHeader(a.status)
	c.W.Write(a.body)
}

func (c *Call) fail(operation string, err error) {
	known := app.AsError(err)
	if known == nil {
		logs.Error("api.error", err, "endpoint", operation)
		known = app.NewError(contract.ErrorCodeInternal, "Internal server error")
	}
	WriteError(c.W, known)
}

// WriteError answers with the error envelope.
func WriteError(w http.ResponseWriter, e *app.Error) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Type", jsonType)
	if details, ok := e.Details.(map[string]any); ok {
		// How an error says when to come back: a rate limit, a request that is still being carried out.
		switch s := details["retryAfterSeconds"].(type) {
		case int64:
			h.Set("Retry-After", strconv.FormatInt(s, 10))
		case float64:
			h.Set("Retry-After", strconv.FormatInt(int64(math.Ceil(s)), 10))
		}
	}
	body := map[string]any{"code": e.Code, "message": e.Message}
	if e.Details != nil {
		body["details"] = e.Details
	}
	raw, err := json.Marshal(map[string]any{"error": body}, json.Deterministic(true))
	if err != nil {
		logs.Error("api.error_unprintable", err)
		raw = []byte(`{"error":{"code":"internal","message":"Internal server error"}}`)
		e.Status = http.StatusInternalServerError
	}
	w.WriteHeader(e.Status)
	w.Write(raw)
}
