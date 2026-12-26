package schema

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
)

// Opt is a field that can be absent, null or a value.
type Opt[T any] struct {
	Set bool
	V   *T
}

// Some is a field with this value.
func Some[T any](v T) Opt[T] { return Opt[T]{Set: true, V: &v} }

// Maybe is a field that is there, null when v is nil.
func Maybe[T any](v *T) Opt[T] { return Opt[T]{Set: true, V: v} }

func (o Opt[T]) IsZero() bool { return !o.Set }

// Given is the value for a column and whether the field is there.
func (o Opt[T]) Given() (any, bool) { return o.V, o.Set }

// Or is the value when the field is there, else the fallback.
func (o Opt[T]) Or(fallback *T) *T {
	if o.Set {
		return o.V
	}
	return fallback
}

func (o Opt[T]) MarshalJSONTo(enc *jsontext.Encoder) error { return json.MarshalEncode(enc, o.V) }

func (o *Opt[T]) UnmarshalJSONFrom(dec *jsontext.Decoder) error {
	o.Set = true
	return json.UnmarshalDecode(dec, &o.V)
}

func (o *Opt[T]) decode(v any) error {
	o.Set = true
	return Decode(v, &o.V)
}
