// Package contract is the API as the server sees it: the types, constants, validation and endpoints generated from
// src/lib/api by scripts/gen-go.ts, and the checks the generated validation calls.
package contract

import (
	"io"
	"net/http"

	"github.com/orellbuehler/hauswart/internal/schema"
)

// Auth says who may call an endpoint.
type Auth string

const (
	AuthSession Auth = "session"
	AuthBearer  Auth = "bearer"
	AuthBoth    Auth = "both"
	AuthPublic  Auth = "public"
)

// Meta is the entry of one operation in the registry.
type Meta struct {
	ID              string
	Method          string
	Path            string
	Auth            Auth
	Scopes          []string
	Params          *schema.S
	Query           *schema.S
	Body            *schema.S
	Multipart       bool
	Binary          bool
	ContentTypes    []string
	Status          int
	SetsSession     bool
	IdempotencyKey  bool
	MaxBodyBytes    int64
	TooLargeDetails map[string]any
	Errors          []string
}

// Endpoint ties an operation to the types of its parameters, query, body and answer.
type Endpoint[P, Q, B, R any] struct{ *Meta }

// AnyEndpoint is an Endpoint without its types.
type AnyEndpoint interface {
	Info() *Meta
	// New is a pointer to a zero value of the type of one part: params, query, body or response.
	New(part string) any
}

func (e Endpoint[P, Q, B, R]) Info() *Meta { return e.Meta }

func (e Endpoint[P, Q, B, R]) New(part string) any {
	switch part {
	case "params":
		return new(P)
	case "query":
		return new(Q)
	case "body":
		return new(B)
	}
	return new(R)
}

// None stands for a part an operation does not have.
type None struct{}

// Binary is the finished answer of an endpoint that sends a file.
type Binary struct {
	Status int
	Header http.Header
	Body   []byte
	// File is sent instead of Body when it is set.
	File string
	// Stream is sent instead of Body when it is set, and closed. One that fails cuts the answer off.
	Stream io.ReadCloser
}

// Page is one page of a list; NextCursor is null on the last one.
type Page[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"nextCursor"`
}

// PageOf is a list as one page.
func PageOf[A, B any](items []A, f func(A) B) Page[B] {
	out := Page[B]{Items: make([]B, len(items))}
	for i, item := range items {
		out.Items[i] = f(item)
	}
	return out
}
