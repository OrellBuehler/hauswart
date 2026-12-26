// Package schema validates request data against the contract of src/lib/api (Zod), which
// scripts/gen-go.ts writes out as Go values. The messages and the order of the issues are Zod's.
package schema

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"
)

type undefined struct{}

// Undefined is an absent value: a key that was not sent.
var Undefined any = undefined{}

// Obj is a JSON object that keeps the order of its keys.
type Obj struct {
	Keys []string
	M    map[string]any
}

func NewObj() *Obj { return &Obj{M: map[string]any{}} }

func (o *Obj) Get(key string) any {
	if v, ok := o.M[key]; ok {
		return v
	}
	return Undefined
}

func (o *Obj) Has(key string) bool {
	v, ok := o.M[key]
	return ok && v != Undefined
}

func (o *Obj) Set(key string, v any) {
	if _, ok := o.M[key]; !ok {
		o.Keys = append(o.Keys, key)
	}
	o.M[key] = v
}

func (o *Obj) Delete(key string) {
	if _, ok := o.M[key]; ok {
		delete(o.M, key)
		o.Keys = slices.DeleteFunc(o.Keys, func(k string) bool { return k == key })
	}
}

func (o *Obj) MarshalJSONTo(enc *jsontext.Encoder) error {
	if err := enc.WriteToken(jsontext.BeginObject); err != nil {
		return err
	}
	for _, k := range o.Keys {
		v := o.M[k]
		if v == Undefined {
			continue
		}
		if err := enc.WriteToken(jsontext.String(k)); err != nil {
			return err
		}
		if err := json.MarshalEncode(enc, v); err != nil {
			return err
		}
	}
	return enc.WriteToken(jsontext.EndObject)
}

// File is an uploaded part of a multipart body.
type File struct {
	Name  string
	Type  string
	Bytes []byte
}

var lenient = []jsontext.Options{jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true)}

// ParseJSON reads one JSON value: objects as *Obj, arrays as []any, numbers as float64.
func ParseJSON(text []byte) (any, error) {
	opts := make([]jsontext.Options, len(lenient))
	copy(opts, lenient)
	dec := jsontext.NewDecoder(bytes.NewReader(text), opts...)
	v, err := readValue(dec)
	if err != nil {
		return nil, err
	}
	if _, err := dec.ReadToken(); err != io.EOF {
		if err == nil {
			err = &jsontext.SyntacticError{Err: io.ErrUnexpectedEOF}
		}
		return nil, err
	}
	return v, nil
}

func readValue(dec *jsontext.Decoder) (any, error) {
	tok, err := dec.ReadToken()
	if err != nil {
		return nil, err
	}
	switch tok.Kind() {
	case 'n':
		return nil, nil
	case 't':
		return true, nil
	case 'f':
		return false, nil
	case '"':
		return tok.String(), nil
	case '0':
		return parseFloat(tok.String()), nil
	case '[':
		out := []any{}
		for dec.PeekKind() != ']' {
			v, err := readValue(dec)
			if err != nil {
				return nil, err
			}
			out = append(out, v)
		}
		_, err := dec.ReadToken()
		return out, err
	case '{':
		out := NewObj()
		for dec.PeekKind() != '}' {
			key, err := dec.ReadToken()
			if err != nil {
				return nil, err
			}
			k := key.String()
			v, err := readValue(dec)
			if err != nil {
				return nil, err
			}
			out.Set(k, v)
		}
		_, err := dec.ReadToken()
		return out, err
	}
	return nil, io.ErrUnexpectedEOF
}

func parseFloat(s string) float64 {
	f, err := strconv.ParseFloat(s, 64)
	if err != nil && !math.IsInf(f, 0) {
		return math.NaN()
	}
	return f
}

const jsSpace = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

// Trim removes what String.prototype.trim removes.
func Trim(s string) string { return strings.Trim(s, jsSpace) }

// Len is the length of a string as JavaScript counts it, in UTF-16 units.
func Len(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}

// ToNumber is JavaScript's Number(value).
func ToNumber(v any) float64 {
	switch v := v.(type) {
	case nil:
		return 0
	case bool:
		if v {
			return 1
		}
		return 0
	case float64:
		return v
	case string:
		s := Trim(v)
		if s == "" {
			return 0
		}
		if len(s) > 2 && s[0] == '0' {
			base := map[byte]int{'x': 16, 'X': 16, 'o': 8, 'O': 8, 'b': 2, 'B': 2}[s[1]]
			if base != 0 {
				n, err := strconv.ParseUint(s[2:], base, 64)
				if err != nil {
					return math.NaN()
				}
				return float64(n)
			}
		}
		switch s {
		case "Infinity", "+Infinity":
			return math.Inf(1)
		case "-Infinity":
			return math.Inf(-1)
		}
		for _, c := range s {
			if !strings.ContainsRune("0123456789+-.eE", c) {
				return math.NaN()
			}
		}
		return parseFloat(s)
	case []any:
		if len(v) == 0 {
			return 0
		}
		if len(v) == 1 {
			return ToNumber(v[0])
		}
	}
	return math.NaN()
}

// Number writes a number as JavaScript does.
func Number(f float64) string {
	switch {
	case math.IsNaN(f):
		return "NaN"
	case math.IsInf(f, 1):
		return "Infinity"
	case math.IsInf(f, -1):
		return "-Infinity"
	case f == 0:
		return "0"
	}
	b, err := json.Marshal(f)
	if err != nil {
		return "NaN"
	}
	return string(b)
}
