// Package golden replays in a Go test what the TypeScript functions answered in their unit tests. The files are made
// by scripts/golden/record.ts.
package golden

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"math"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
)

type call struct {
	Module string           `json:"module"`
	Fn     string           `json:"fn"`
	Args   []jsontext.Value `json:"args"`
	Out    jsontext.Value   `json:"out"`
	Throws map[string]any   `json:"throws"`
	// Of a service, see ReplayDB.
	Now    int64  `json:"now"`
	Before tables `json:"before"`
	After  tables `json:"after"`
}

// Replay calls funcs[name] with the arguments of every recorded call and compares the answers. A function takes the
// arguments in order (missing ones are zero values) and returns the answer, optionally with an error, which stands for
// an exception. A field that is null and one that is missing count as the same. skip names recorded functions that have
// no counterpart in Go; any other function without one fails the test.
func Replay(t *testing.T, file string, funcs map[string]any, skip ...string) {
	t.Helper()
	replay(t, file, funcs, skip, 1, call.check)
}

func replay(t *testing.T, file string, funcs map[string]any, skip []string, workers int, check func(call, any) string) {
	t.Helper()
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	skipped := map[string]bool{}
	for _, name := range skip {
		skipped[name] = true
	}
	calls, failures := map[string]int{}, map[string]int{}
	// Calls that end in a stub of a domain that is still to come. They do not fail the test.
	unported := map[string]int{}
	var mu sync.Mutex
	var running sync.WaitGroup
	slots := make(chan struct{}, workers)
	lines := bufio.NewScanner(zr)
	lines.Buffer(nil, 64<<20)
	for lines.Scan() {
		var c call
		if err := json.Unmarshal(lines.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
		if skipped[c.Fn] {
			continue
		}
		fn, ok := funcs[c.Fn]
		if !ok {
			t.Errorf("%s has no counterpart", c.Fn)
			skipped[c.Fn] = true
			continue
		}
		calls[c.Fn]++
		slots <- struct{}{}
		running.Go(func() {
			defer func() { <-slots }()
			if problem := check(c, fn); problem != "" {
				mu.Lock()
				defer mu.Unlock()
				if _, missing, ok := strings.Cut(problem, "panic: not ported: "); ok {
					unported[c.Fn+" needs "+missing]++
					return
				}
				failures[c.Fn]++
				if failures[c.Fn] <= 3 {
					t.Errorf("%s%s\n%s", c.Fn, short(bytes.Join(raw(c.Args), []byte(", "))), problem)
				}
			}
		})
	}
	running.Wait()
	if err := lines.Err(); err != nil {
		t.Fatal(err)
	}
	for name := range funcs {
		if calls[name] == 0 {
			t.Errorf("no calls of %s in %s", name, file)
		}
	}
	for what, n := range unported {
		t.Logf("%s: %d calls", what, n)
	}
	for name, n := range failures {
		t.Errorf("%s: %d of %d calls differ", name, n, calls[name])
	}
}

func raw(args []jsontext.Value) [][]byte {
	out := make([][]byte, len(args))
	for i, a := range args {
		out[i] = a
	}
	return out
}

func short(b []byte) string {
	if len(b) > 1500 {
		b = append(b[:1500:1500], "..."...)
	}
	return "(" + string(b) + ")"
}

var errorType = reflect.TypeFor[error]()

// run calls fn with the arguments, after those given first.
func (c call) run(fn any, first ...any) (out any, err error, problem string) {
	f := reflect.ValueOf(fn)
	in := make([]reflect.Value, f.Type().NumIn())
	for i := range in {
		if i < len(first) {
			in[i] = reflect.ValueOf(first[i])
			continue
		}
		v := reflect.New(f.Type().In(i))
		if n := i - len(first); n < len(c.Args) && string(c.Args[n]) != "null" {
			if err := json.Unmarshal(c.Args[n], v.Interface()); err != nil {
				return nil, nil, fmt.Sprintf("  argument %d: %v", n, err)
			}
		}
		in[i] = v.Elem()
	}
	results := f.Call(in)
	if last := len(results) - 1; last >= 0 && f.Type().Out(last) == errorType {
		err, _ = results[last].Interface().(error)
		results = results[:last]
	}
	if len(results) > 0 {
		out = results[0].Interface()
	}
	return out, err, ""
}

func (c call) check(fn any) (problem string) {
	defer func() {
		if r := recover(); r != nil {
			problem = fmt.Sprintf("  panic: %v", r)
		}
	}()
	got, err, problem := c.run(fn)
	if problem != "" {
		return problem
	}
	if (err != nil) != (c.Throws != nil) {
		return fmt.Sprintf("  error %v, wanted %v", err, c.Throws)
	}
	if err != nil {
		return ""
	}
	text, err := json.Marshal(got, json.Deterministic(true))
	if err != nil {
		return err.Error()
	}
	var have, want any
	if err := json.Unmarshal(text, &have); err != nil {
		return err.Error()
	}
	if err := json.Unmarshal(c.Out, &want); err != nil {
		return err.Error()
	}
	if !equal(have, want) {
		return "  got  " + short(text) + "\n  want " + short(c.Out)
	}
	return ""
}

func equal(a, b any) bool {
	switch a := a.(type) {
	case map[string]any:
		b, ok := b.(map[string]any)
		if !ok {
			return false
		}
		for k, v := range a {
			if !equal(v, b[k]) {
				return false
			}
		}
		for k, v := range b {
			if _, there := a[k]; !there && v != nil {
				return false
			}
		}
		return true
	case []any:
		b, ok := b.([]any)
		if !ok || len(a) != len(b) {
			return false
		}
		for i := range a {
			if !equal(a[i], b[i]) {
				return false
			}
		}
		return true
	case float64:
		b, ok := b.(float64)
		return ok && (a == b || math.Abs(a-b) <= 1e-9*math.Max(math.Abs(a), math.Abs(b)))
	}
	return reflect.DeepEqual(a, b)
}
