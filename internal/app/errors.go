package app

import (
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"maps"
	"math"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// Error is an error the API answers with: a code, a message a client may show and optional details.
type Error struct {
	Code    string
	Message string
	Status  int
	Details any
	Cause   error
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }
func (e *Error) Unwrap() error { return e.Cause }

// With sets the details.
func (e *Error) With(details any) *Error {
	e.Details = details
	return e
}

// WithStatus overrides the status of the code (413, 415, ...).
func (e *Error) WithStatus(status int) *Error {
	e.Status = status
	return e
}

func NewError(code, message string) *Error {
	return &Error{Code: code, Message: message, Status: contract.ErrorStatus[code]}
}

// AsError is the API error in err's chain, nil when there is none.
func AsError(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return nil
}

// HasCode says whether err is an API error with this code.
func HasCode(err error, code string) bool {
	e := AsError(err)
	return e != nil && e.Code == code
}

// NotFound: `NotFound("Task")` says "Task not found".
func NotFound(what string) *Error {
	return NewError(contract.ErrorCodeNotFound, what+" not found")
}

func Forbidden(message string) *Error {
	return NewError(contract.ErrorCodeForbidden, message)
}

func Conflict(message string) *Error {
	return NewError(contract.ErrorCodeConflict, message)
}

// Invalid is a 400 with a message of its own.
func Invalid(message string) *Error {
	return NewError(contract.ErrorCodeInvalidRequest, message)
}

// InvalidField is a 400 in the shape of a schema failure, for checks only the database can make.
func InvalidField(field, message string) *Error { return InvalidIn("body", field, message) }

// InvalidIn is InvalidField for another part of the request: body, query or header.
func InvalidIn(source, field, message string) *Error {
	return Invalid("Invalid request").With(map[string]any{
		source: map[string]any{
			"formErrors":  []string{},
			"fieldErrors": map[string][]string{field: {message}},
		},
	})
}

// InvalidFieldWith is InvalidField plus details beside it (a `code` a client can read instead of the message).
func InvalidFieldWith(field, message string, extra map[string]any) *Error {
	e := InvalidField(field, message)
	maps.Copy(e.Details.(map[string]any), extra)
	return e
}

// RateLimited is a 429; `details.retryAfterSeconds` also becomes the Retry-After header.
func RateLimited(message string, retryAfterMS int64) *Error {
	return NewError(contract.ErrorCodeRateLimited, message).With(map[string]any{
		"retryAfterSeconds": int64(math.Max(1, math.Ceil(float64(retryAfterMS)/1000))),
	})
}

// EncodeCursor makes an opaque cursor of what a page needs to go on.
func EncodeCursor(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// DecodeCursor reads a cursor; a forged or stale one is a 400. T's fields are all required; a T with a `Valid() bool`
// method is asked too.
func DecodeCursor[T any](cursor string) (T, error) {
	var out T
	invalid := InvalidIn("query", "cursor", "Invalid cursor")
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return out, invalid
	}
	var fields, wanted map[string]any
	if json.Unmarshal(raw, &fields) != nil || json.Unmarshal(raw, &out) != nil {
		return out, invalid
	}
	if b, err := json.Marshal(out); err != nil || json.Unmarshal(b, &wanted) != nil {
		return out, invalid
	}
	for k := range wanted {
		if _, ok := fields[k]; !ok {
			return out, invalid
		}
	}
	if v, ok := any(out).(interface{ Valid() bool }); ok && !v.Valid() {
		return out, invalid
	}
	return out, nil
}

type offset struct {
	O int64 `json:"o"`
}

func (o offset) Valid() bool { return o.O >= 0 }

// Paginate pages through a list that is already sorted; the cursor carries the offset.
func Paginate[T any](items []T, cursor *string, limit int64) (contract.Page[T], error) {
	at := int64(0)
	if cursor != nil && *cursor != "" {
		o, err := DecodeCursor[offset](*cursor)
		if err != nil {
			return contract.Page[T]{}, err
		}
		at = o.O
	}
	n := int64(len(items))
	page := contract.Page[T]{Items: items[min(at, n):min(at+limit, n)]}
	if at+limit < n {
		next := EncodeCursor(offset{at + limit})
		page.NextCursor = &next
	}
	return page, nil
}

// PageOf cuts the extra row off a keyset page that was fetched with `limit + 1`; the cursor is made from the last row
// that stays.
func PageOf[R any](rows []R, limit int64, cursorOf func(R) any) ([]R, *string) {
	if int64(len(rows)) <= limit {
		return rows, nil
	}
	rows = rows[:limit]
	next := EncodeCursor(cursorOf(rows[limit-1]))
	return rows, &next
}
