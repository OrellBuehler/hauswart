package schema

import (
	"encoding"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"reflect"
	"strings"
	"sync"
)

type decoder interface{ decode(v any) error }

var (
	decoderType = reflect.TypeFor[decoder]()
	textType    = reflect.TypeFor[encoding.TextUnmarshaler]()
	rawType     = reflect.TypeFor[jsontext.Value]()
	fileType    = reflect.TypeFor[*File]()
)

// Decode fills a Go value from what Parse returned.
func Decode(v any, dst any) error {
	return decodeInto(v, reflect.ValueOf(dst).Elem())
}

type goField struct {
	name  string
	index []int
}

var fieldCache sync.Map

func fieldsOf(t reflect.Type) []goField {
	if f, ok := fieldCache.Load(t); ok {
		return f.([]goField)
	}
	var out []goField
	for _, f := range reflect.VisibleFields(t) {
		if f.Anonymous || !f.IsExported() {
			continue
		}
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}
		out = append(out, goField{name, f.Index})
	}
	fieldCache.Store(t, out)
	return out
}

func decodeInto(v any, dst reflect.Value) error {
	if v == Undefined {
		return nil
	}
	t := dst.Type()
	if reflect.PointerTo(t).Implements(decoderType) {
		return dst.Addr().Interface().(decoder).decode(v)
	}
	if t == rawType {
		raw, err := json.Marshal(v)
		dst.SetBytes(raw)
		return err
	}
	if t == fileType {
		if f, ok := v.(*File); ok {
			dst.Set(reflect.ValueOf(f))
		}
		return nil
	}
	if s, ok := v.(string); ok && reflect.PointerTo(t).Implements(textType) {
		return dst.Addr().Interface().(encoding.TextUnmarshaler).UnmarshalText([]byte(s))
	}
	mismatch := func() error { return fmt.Errorf("cannot decode %s into %s", typeName(v), t) }
	switch dst.Kind() {
	case reflect.Interface:
		if v != nil {
			dst.Set(reflect.ValueOf(Plain(v)))
		}
	case reflect.Pointer:
		if v == nil {
			return nil
		}
		dst.Set(reflect.New(t.Elem()))
		return decodeInto(v, dst.Elem())
	case reflect.String:
		s, ok := v.(string)
		if !ok {
			return mismatch()
		}
		dst.SetString(s)
	case reflect.Bool:
		b, ok := v.(bool)
		if !ok {
			return mismatch()
		}
		dst.SetBool(b)
	case reflect.Int64, reflect.Int:
		f, ok := v.(float64)
		if !ok {
			return mismatch()
		}
		dst.SetInt(int64(f))
	case reflect.Float64:
		f, ok := v.(float64)
		if !ok {
			return mismatch()
		}
		dst.SetFloat(f)
	case reflect.Slice:
		items, ok := v.([]any)
		if !ok {
			return mismatch()
		}
		out := reflect.MakeSlice(t, len(items), len(items))
		for i, item := range items {
			if err := decodeInto(item, out.Index(i)); err != nil {
				return err
			}
		}
		dst.Set(out)
	case reflect.Map:
		o, ok := v.(*Obj)
		if !ok {
			return mismatch()
		}
		out := reflect.MakeMapWithSize(t, len(o.Keys))
		for _, k := range o.Keys {
			item := reflect.New(t.Elem()).Elem()
			if err := decodeInto(o.M[k], item); err != nil {
				return err
			}
			out.SetMapIndex(reflect.ValueOf(k), item)
		}
		dst.Set(out)
	case reflect.Struct:
		o, ok := v.(*Obj)
		if !ok {
			return mismatch()
		}
		for _, f := range fieldsOf(t) {
			if item, ok := o.M[f.name]; ok {
				if err := decodeInto(item, dst.FieldByIndex(f.index)); err != nil {
					return fmt.Errorf("%s: %w", f.name, err)
				}
			}
		}
	default:
		return mismatch()
	}
	return nil
}

// Plain turns ordered objects into maps, for code that takes JSON as it comes.
func Plain(v any) any {
	switch v := v.(type) {
	case *Obj:
		out := make(map[string]any, len(v.Keys))
		for _, k := range v.Keys {
			if v.M[k] != Undefined {
				out[k] = Plain(v.M[k])
			}
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = Plain(item)
		}
		return out
	}
	return v
}

// ParseInto validates a value and decodes it into a Go type.
func ParseInto[T any](s *S, v any) (T, []Issue, error) {
	var out T
	parsed, issues := s.Parse(v)
	if len(issues) > 0 {
		return out, issues, nil
	}
	return out, nil, Decode(parsed, &out)
}

// Stored reads a JSON column through its schema. A stored value that no longer fits is a bug or a hand edit; the
// error names the column, never the content.
func Stored[T any](s *S, raw []byte, what string) (T, error) {
	var out T
	v, err := ParseJSON(raw)
	if err != nil {
		return out, fmt.Errorf("stored %s is not JSON", what)
	}
	out, issues, err := ParseInto[T](s, v)
	if err != nil || len(issues) > 0 {
		return out, fmt.Errorf("stored %s is invalid", what)
	}
	return out, nil
}

// Flat is the wire form of the issues of one part of a request (Zod's flattenError plus unknownKeys).
type Flat struct {
	FormErrors  []string            `json:"formErrors"`
	FieldErrors map[string][]string `json:"fieldErrors"`
	UnknownKeys []string            `json:"unknownKeys,omitzero"`
}

func Flatten(issues []Issue) Flat {
	out := Flat{FormErrors: []string{}, FieldErrors: map[string][]string{}}
	for _, i := range issues {
		if len(i.Path) == 0 {
			out.FormErrors = append(out.FormErrors, i.Message)
			if i.UnknownKeys != nil {
				out.UnknownKeys = append(out.UnknownKeys, i.UnknownKeys...)
			}
			continue
		}
		key := fmt.Sprint(i.Path[0])
		out.FieldErrors[key] = append(out.FieldErrors[key], i.Message)
	}
	return out
}
