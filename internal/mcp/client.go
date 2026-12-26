package mcp

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Do sends one request to the API: over the network, or into the server's own handler.
type Do func(*http.Request) (*http.Response, error)

// client calls the API as the token the server was built for.
type client struct {
	do          Do
	base, token string
}

// query holds the query parameters of a call; a nil one is left out.
type query map[string]any

// apiError is a refusal of the API.
type apiError struct {
	status        int
	code, message string
	details       any
}

func (e *apiError) Error() string { return e.message }

// transportError is a request that got no answer.
type transportError struct{ err error }

func (e *transportError) Error() string {
	// The innermost message says what happened ("connection refused"); the wrappers repeat the address.
	err := e.err
	for u := errors.Unwrap(err); u != nil; u = errors.Unwrap(err) {
		err = u
	}
	return err.Error()
}

func (e *transportError) Unwrap() error { return e.err }

var mismatch = &apiError{code: contract.ErrorCodeInternal, message: "The server response did not match the API contract"}

var statusCodes = map[int]string{
	401: contract.ErrorCodeUnauthenticated,
	403: contract.ErrorCodeForbidden,
	404: contract.ErrorCodeNotFound,
	409: contract.ErrorCodeConflict,
	429: contract.ErrorCodeRateLimited,
}

var pathParam = regexp.MustCompile(`\{\w+\}`)

func (c *client) request(ctx context.Context, meta *contract.Meta, q query, body any, params []string) (*http.Response, []byte, error) {
	dots, missing := false, ""
	n := 0
	path := pathParam.ReplaceAllStringFunc(meta.Path, func(name string) string {
		p := params[n]
		n++
		if p == "" {
			missing = strings.Trim(name, "{}")
		}
		dots = dots || p == "." || p == ".."
		return url.PathEscape(p)
	})
	if missing != "" {
		return nil, nil, fmt.Errorf("%s: missing path parameter \"%s\"", meta.ID, missing)
	}
	// An address with such a segment is another address: nothing is found there.
	if dots {
		return nil, nil, &apiError{status: 404, code: contract.ErrorCodeNotFound, message: "Not found"}
	}
	values := url.Values{}
	for name, v := range q {
		for _, s := range queryText(v) {
			values.Add(name, s)
		}
	}
	if len(values) > 0 {
		path += "?" + values.Encode()
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body, json.Deterministic(true))
		if err != nil {
			return nil, nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, meta.Method, c.base+path, reader)
	if err != nil {
		return nil, nil, &transportError{err}
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if meta.Binary {
		req.Header.Set("Accept", strings.Join(meta.ContentTypes, ", "))
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.do(req)
	if err != nil {
		return nil, nil, &transportError{err}
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, nil, &transportError{err}
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return nil, nil, errorFrom(res.StatusCode, raw)
	}
	return res, raw, nil
}

// queryText writes a query value as URLSearchParams would.
func queryText(v any) []string {
	r := reflect.ValueOf(v)
	for r.Kind() == reflect.Pointer {
		r = r.Elem()
	}
	switch r.Kind() {
	case reflect.Invalid:
		return nil
	case reflect.String:
		return []string{r.String()}
	case reflect.Float64:
		return []string{schema.Number(r.Float())}
	case reflect.Slice:
		var out []string
		for i := range r.Len() {
			out = append(out, queryText(r.Index(i).Interface())...)
		}
		return out
	}
	raw, err := json.Marshal(r.Interface())
	if err != nil {
		return nil
	}
	return []string{string(raw)}
}

func errorFrom(status int, raw []byte) error {
	if v, err := schema.ParseJSON(raw); err == nil {
		if body, ok := v.(*schema.Obj); ok {
			if e, ok := body.Get("error").(*schema.Obj); ok {
				code, _ := e.Get("code").(string)
				message, ok := e.Get("message").(string)
				if ok && slices.Contains(contract.ErrorCodes, code) {
					var details any
					if e.Has("details") {
						details = e.Get("details")
					}
					return &apiError{status, code, message, details}
				}
			}
		}
	}
	code := statusCodes[status]
	if code == "" {
		code = contract.ErrorCodeInternal
	}
	return &apiError{status: status, code: code, message: "Request failed with status " + schema.Number(float64(status))}
}

// get performs an operation that takes no body.
func get[P, Q, B, R any](s *session, e contract.Endpoint[P, Q, B, R], q query, params ...string) (R, error) {
	return answer[R](s.api.request(s.ctx, e.Meta, q, nil, params))
}

// send performs an operation with a body.
func send[P, Q, B, R any](s *session, e contract.Endpoint[P, Q, B, R], body any, params ...string) (R, error) {
	return answer[R](s.api.request(s.ctx, e.Meta, nil, body, params))
}

func answer[R any](res *http.Response, raw []byte, err error) (out R, _ error) {
	if err != nil {
		return out, err
	}
	switch p := any(&out).(type) {
	case *contract.Binary:
		*p = contract.Binary{Status: res.StatusCode, Header: res.Header, Body: raw}
		return out, nil
	case *contract.None:
		return out, nil
	}
	if len(raw) > 0 && json.Unmarshal(raw, &out) != nil {
		return out, mismatch
	}
	return out, nil
}

// all is every item of a list that comes in pages.
func all[P, Q, B, T any](s *session, e contract.Endpoint[P, Q, B, contract.Page[T]], q query, params ...string) ([]T, error) {
	items := []T{}
	for {
		page, err := get(s, e, q, params...)
		if err != nil {
			return nil, err
		}
		items = append(items, page.Items...)
		if page.NextCursor == nil || *page.NextCursor == "" {
			return items, nil
		}
		q["cursor"] = page.NextCursor
	}
}
