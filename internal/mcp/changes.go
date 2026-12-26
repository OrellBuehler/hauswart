package mcp

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"slices"

	"github.com/orellbuehler/hauswart/internal/schema"
)

// body is the body of a request: the members that are sent, under their names.
type body map[string]any

// bodyOf is the arguments that were passed, without those named. The struct marks what may be left out with omitzero.
func bodyOf(in any, leave ...string) (body, error) {
	raw, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	var members map[string]jsontext.Value
	if err := json.Unmarshal(raw, &members); err != nil {
		return nil, err
	}
	out := body{}
	for name, v := range members {
		if !slices.Contains(leave, name) {
			out[name] = v
		}
	}
	return out, nil
}

// set adds a member that has a value: a nil pointer, an unset Opt and an empty id stay out.
func (b body) set(name string, v any) body {
	switch x := v.(type) {
	case nil:
		return b
	case *string:
		if x == nil {
			return b
		}
	case *int64:
		if x == nil {
			return b
		}
	case *bool:
		if x == nil {
			return b
		}
	case *float64:
		if x == nil {
			return b
		}
	case string:
		if x == "" {
			return b
		}
	case []string:
		if x == nil {
			return b
		}
	case schema.Opt[string]:
		if !x.Set {
			return b
		}
	case schema.Opt[int64]:
		if !x.Set {
			return b
		}
	}
	b[name] = v
	return b
}

// changes refuses a change that names no field instead of sending it.
func changes(b body) (body, error) {
	if len(b) == 0 {
		return nil, invalid("Nothing to change: pass at least one field.")
	}
	return b, nil
}

// need is a field a new record cannot do without.
func need[T any](v *T, field, what string) (T, error) {
	if v == nil {
		var none T
		return none, invalid("%s is required to create %s.", field, what)
	}
	return *v, nil
}

// needs refuses a new record that lacks a member it cannot do without; named are pairs of member and argument.
func (b body) needs(what string, named ...string) error {
	for i := 0; i < len(named); i += 2 {
		if _, ok := b[named[i]]; !ok {
			return invalid("%s is required to create %s.", named[i+1], what)
		}
	}
	return nil
}

// idOf is the id behind a reference; null (clear) and absent (leave) pass through.
func idOf(ref schema.Opt[string], resolve func(string) (string, error)) (schema.Opt[string], error) {
	if !ref.Set || ref.V == nil {
		return ref, nil
	}
	id, err := resolve(*ref.V)
	return schema.Some(id), err
}

// objectOf reads an argument that was taken as it came, its members in their order.
func objectOf(raw jsontext.Value) *schema.Obj {
	if v, err := schema.ParseJSON(raw); err == nil {
		if o, ok := v.(*schema.Obj); ok {
			return o
		}
	}
	return nil
}
