package core

import (
	"fmt"
	"reflect"
	"slices"
	"sync"

	"github.com/orellbuehler/hauswart/internal/schema"
)

type wirePlan struct {
	steps []func(dst, src reflect.Value)
}

type wireKey struct{ dst, src reflect.Type }

var wirePlans sync.Map

// wire copies a row (or another struct) to a type of the contract, field by field of the same name. A field of the
// contract that src does not have has to be named in own, for the caller to set: anything else is a mistake and panics,
// so a new field of the API cannot be forgotten.
func wire[T any](src any, own ...string) T {
	var out T
	dst, from := reflect.ValueOf(&out).Elem(), reflect.ValueOf(src)
	key := wireKey{dst.Type(), from.Type()}
	plan, ok := wirePlans.Load(key)
	if !ok {
		plan, _ = wirePlans.LoadOrStore(key, planWire(key, own))
	}
	for _, step := range plan.(*wirePlan).steps {
		step(dst, from)
	}
	return out
}

func planWire(key wireKey, own []string) *wirePlan {
	plan := &wirePlan{}
	for _, f := range reflect.VisibleFields(key.dst) {
		if f.Anonymous || slices.Contains(own, f.Name) {
			continue
		}
		s, ok := key.src.FieldByName(f.Name)
		if !ok {
			panic(fmt.Sprintf("%s has no %s for %s", key.src, f.Name, key.dst))
		}
		to, from := f.Index, s.Index
		switch {
		case s.Type == f.Type:
			plan.steps = append(plan.steps, func(dst, src reflect.Value) {
				dst.FieldByIndex(to).Set(src.FieldByIndex(from))
			})
		case f.Type.Kind() == reflect.Pointer && f.Type.Elem() == s.Type:
			plan.steps = append(plan.steps, func(dst, src reflect.Value) {
				p := reflect.New(s.Type)
				p.Elem().Set(src.FieldByIndex(from))
				dst.FieldByIndex(to).Set(p)
			})
		case isOpt(f.Type) && f.Type.Field(1).Type == s.Type:
			plan.steps = append(plan.steps, func(dst, src reflect.Value) {
				o := dst.FieldByIndex(to)
				o.Field(0).SetBool(true)
				o.Field(1).Set(src.FieldByIndex(from))
			})
		default:
			panic(fmt.Sprintf("%s.%s is a %s, %s.%s a %s", key.src, s.Name, s.Type, key.dst, f.Name, f.Type))
		}
	}
	return plan
}

func isOpt(t reflect.Type) bool {
	return t.Kind() == reflect.Struct && t.NumField() == 2 && t.PkgPath() == reflect.TypeFor[schema.Opt[int]]().PkgPath() &&
		t.Field(0).Name == "Set" && t.Field(1).Name == "V"
}
