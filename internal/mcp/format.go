package mcp

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"io"
	"math"
	"strconv"
	"strings"
)

// row is an object of a result, its members in the order the model reads them.
type row []entry

type entry struct {
	key   string
	value any
}

func (r row) MarshalJSONTo(enc *jsontext.Encoder) error {
	if err := enc.WriteToken(jsontext.BeginObject); err != nil {
		return err
	}
	for _, e := range r {
		if err := enc.WriteToken(jsontext.String(e.key)); err != nil {
			return err
		}
		if err := json.MarshalEncode(enc, e.value); err != nil {
			return err
		}
	}
	return enc.WriteToken(jsontext.EndObject)
}

// compact is a value as JSON without its null members: an absent field means "none", which saves tokens.
func compact(v any) (string, error) {
	raw, err := json.Marshal(v, json.Deterministic(true))
	if err != nil {
		return "", err
	}
	dec := jsontext.NewDecoder(bytes.NewReader(raw))
	var out bytes.Buffer
	enc := jsontext.NewEncoder(&out)
	for {
		token, err := dec.ReadToken()
		if err == io.EOF {
			return strings.TrimSuffix(out.String(), "\n"), nil
		}
		if err != nil {
			return "", err
		}
		// Peeking takes the token's buffer away.
		token = token.Clone()
		// Object members alternate name, value: an odd count means a name has just been read.
		if token.Kind() == '"' {
			if kind, n := dec.StackIndex(dec.StackDepth()); kind == '{' && n%2 == 1 && dec.PeekKind() == 'n' {
				if _, err := dec.ReadToken(); err != nil {
					return "", err
				}
				continue
			}
		}
		if err := enc.WriteToken(token); err != nil {
			return "", err
		}
	}
}

// plural is `1 task`, `2 tasks`.
func plural(n int, one string, many ...string) string {
	word := one
	if n != 1 {
		if len(many) > 0 {
			word = many[0]
		} else {
			word = one + "s"
		}
	}
	return strconv.Itoa(n) + " " + word
}

// moreHint says how to get the rest of a list.
func moreHint(cursor *string) string {
	if cursor == nil || *cursor == "" {
		return ""
	}
	return ` More available: pass cursor "` + *cursor + `".`
}

// round is Math.round at a number of decimals: halves toward the larger number.
func round(value float64, digits int) float64 {
	factor := math.Pow10(digits)
	return math.Floor(value*factor+0.5) / factor
}
