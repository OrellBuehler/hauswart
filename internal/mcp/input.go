package mcp

import (
	"encoding/json/v2"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// kind is one argument of a tool: how it is checked, and how the model is told about it (its JSON Schema).
type kind struct {
	s  *schema.S
	js map[string]any
	in schema.In
	// wrapped: null is written beside the schema, not into its type.
	wrapped bool
}

// field is a named argument; fields are checked, and their problems listed, in this order.
type field struct {
	name string
	kind kind
}

type fields []field

func typed(k schema.Kind, name string) kind {
	return kind{s: &schema.S{K: k}, js: map[string]any{"type": name}}
}

func str() kind     { return typed(schema.String, "string") }
func boolean() kind { return typed(schema.Bool, "boolean") }
func num() kind     { return typed(schema.Num, "number") }

// integer is a whole number without the bounds of a safe integer in the schema: a client hands all of it to the model.
func integer() kind {
	k := typed(schema.Num, "integer")
	k.s.Checks = []schema.Check{{Op: schema.OpInt}}
	k.wrapped = true
	return k
}

// safeInt is a whole number that says its bounds.
func safeInt() kind {
	k := integer()
	k.js["minimum"], k.js["maximum"] = -(1<<53 - 1), 1<<53-1
	return k
}

func anys(values []string) []any {
	out := make([]any, len(values))
	for i, v := range values {
		out[i] = v
	}
	return out
}

func enum(values ...string) kind {
	return kind{s: &schema.S{K: schema.Enum, Values: anys(values)}, js: map[string]any{"type": "string", "enum": values}}
}

// oneOf checks the value like an enum but writes a plain string: a long list costs its length in every tool that takes
// it, and the tool that lists the values says them once.
func oneOf(values ...string) kind {
	return str().refine("Must be one of: "+strings.Join(values, ", "), func(v string) bool { return slices.Contains(values, v) })
}

// yes is the literal `true`.
func yes() kind {
	return kind{s: &schema.S{K: schema.Enum, Values: []any{true}}, js: map[string]any{"type": "boolean", "const": true}}
}

// date is a calendar date, written as a string with a format: the pattern of a date is long, and every date field of
// every tool would carry it.
func date() kind {
	k := str().refine("Use YYYY-MM-DD, "+dates.MinDate+" to "+dates.MaxDate, dates.IsSupported)
	k.js["format"] = "date"
	return k
}

func array(of kind) kind {
	return kind{s: &schema.S{K: schema.Array, Elem: of.s}, js: map[string]any{"type": "array", "items": of.js}}
}

// object is an object of known fields; others are dropped.
func object(f fields) kind {
	s := &schema.S{K: schema.Object}
	properties := map[string]any{}
	js := map[string]any{"type": "object", "properties": properties}
	var required []string
	for _, x := range f {
		properties[x.name] = x.kind.js
		s.Fields = append(s.Fields, schema.Field{Name: x.name, S: x.kind.s, In: x.kind.in, OutOptional: x.kind.in == schema.InOptional})
		if x.kind.in == schema.InRequired {
			required = append(required, x.name)
		}
	}
	if required != nil {
		js["required"] = required
	}
	return kind{s: s, js: js}
}

// loose is an object whose other keys pass: they are free text, and the tool checks the values.
func loose(f ...field) kind {
	k := object(f)
	k.s.Mode = schema.Loose
	k.js["additionalProperties"] = map[string]any{}
	return k
}

// record is an object with any keys and values of one kind.
func record(of kind) kind {
	return kind{
		s:  &schema.S{K: schema.Record, Next: &schema.S{K: schema.String}, Elem: of.s},
		js: map[string]any{"type": "object", "propertyNames": map[string]any{"type": "string"}, "additionalProperties": of.js},
	}
}

func either(options ...kind) kind {
	s := &schema.S{K: schema.Union}
	var js []any
	for _, o := range options {
		s.Options = append(s.Options, o.s)
		js = append(js, o.js)
	}
	return kind{s: s, js: map[string]any{"anyOf": js}}
}

func (k kind) refine(message string, ok func(string) bool) kind {
	k.s.Checks = append(k.s.Checks, schema.Check{Op: schema.OpRefine, Msg: message, Test: func(v any) bool {
		s, _ := v.(string)
		return ok(s)
	}})
	return k
}

func (k kind) check(c schema.Check, key string, value any) kind {
	k.s.Checks = append(k.s.Checks, c)
	k.js[key] = value
	return k
}

func (k kind) min(n float64) kind {
	switch k.js["type"] {
	case "string":
		return k.check(schema.Check{Op: schema.OpMinLen, N: n}, "minLength", n)
	case "array":
		return k.check(schema.Check{Op: schema.OpMinLen, N: n}, "minItems", n)
	}
	return k.check(schema.Check{Op: schema.OpGTE, N: n}, "minimum", n)
}

func (k kind) max(n float64) kind {
	switch k.js["type"] {
	case "string":
		return k.check(schema.Check{Op: schema.OpMaxLen, N: n}, "maxLength", n)
	case "array":
		return k.check(schema.Check{Op: schema.OpMaxLen, N: n}, "maxItems", n)
	}
	return k.check(schema.Check{Op: schema.OpLTE, N: n}, "maximum", n)
}

func (k kind) positive() kind {
	delete(k.js, "minimum")
	return k.check(schema.Check{Op: schema.OpGT}, "exclusiveMinimum", 0)
}

// trim cuts the blanks around a string before the checks that follow.
func (k kind) trim() kind {
	k.s.Checks = append(k.s.Checks, schema.Check{Op: schema.OpTrim})
	return k
}

func (k kind) pattern(re, message string) kind {
	return k.check(schema.Check{Op: schema.OpRegex, Re: re, Msg: message}, "pattern", re)
}

func (k kind) desc(text string) kind {
	k.js["description"] = text
	return k
}

// opt is an argument that may be left out.
func (k kind) opt() kind {
	k.in = schema.InOptional
	return k
}

// def is the value of an argument that is left out.
func (k kind) def(value any) kind {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	k.s = &schema.S{K: schema.Default, Elem: k.s, Default: string(raw)}
	k.js["default"] = value
	k.in = schema.InDefaulted
	return k
}

// orNull also takes null, which clears.
func (k kind) orNull() kind {
	k.s = &schema.S{K: schema.Nullable, Elem: k.s}
	if name, ok := k.js["type"].(string); ok && len(k.js) == 1 && !k.wrapped {
		k.js = map[string]any{"type": []string{name, "null"}}
	} else {
		k.js = map[string]any{"anyOf": []any{k.js, map[string]any{"type": "null"}}}
	}
	return k
}

// text is a text of a change (left out: unchanged); clearable one that null clears.
func text() kind      { return str().opt() }
func clearable() kind { return str().orNull().opt() }

// paging are the arguments of one page of a list, without the bounds the API checks itself.
func paging() fields { return fields{{"limit", integer().opt()}, {"cursor", text()}} }
