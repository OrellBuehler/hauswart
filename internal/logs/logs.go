// Package logs writes one JSON object per line. Never pass names, addresses, document contents or tokens.
package logs

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"os"
	"runtime"
	"runtime/debug"
	"sync"
)

var (
	mu  sync.Mutex
	out io.Writer = os.Stdout
	bad io.Writer = os.Stderr
)

func write(w io.Writer, event string, fields []any) {
	mu.Lock()
	defer mu.Unlock()
	enc := jsontext.NewEncoder(w)
	enc.WriteToken(jsontext.BeginObject)
	enc.WriteToken(jsontext.String("event"))
	enc.WriteToken(jsontext.String(event))
	for i := 0; i+1 < len(fields); i += 2 {
		enc.WriteToken(jsontext.String(fmt.Sprint(fields[i])))
		if err := json.MarshalEncode(enc, fields[i+1]); err != nil {
			json.MarshalEncode(enc, "unprintable")
		}
	}
	enc.WriteToken(jsontext.EndObject)
}

// Verbose adds the text of errors. Only the server under the tests sets it.
var Verbose bool

// Info writes an event with its fields, given as name and value in turn.
func Info(event string, fields ...any) { write(out, event, fields) }

// Warn is Info for something that needs attention.
func Warn(event string, fields ...any) { write(bad, event, fields) }

// Error logs that something failed: what kind of error, never its text, which can hold what a person wrote.
func Error(event string, err error, fields ...any) {
	fields = append(fields, "name", Kind(err))
	if Verbose && err != nil {
		fields = append(fields, "text", err.Error())
	}
	write(bad, event, fields)
}

// Panic logs a recovered panic: where it happened, and what when the program itself or the runtime said it. Neither holds
// what a person wrote.
func Panic(event string, p any) {
	message := ""
	switch p := p.(type) {
	case string:
		message = p
	case runtime.Error:
		message = p.Error()
	}
	Warn(event, "message", message, "stack", string(debug.Stack()))
}

// Kind names an error by its type (or by its own Kind method).
func Kind(err error) string {
	for e := err; e != nil; {
		if k, ok := e.(interface{ Kind() string }); ok {
			return k.Kind()
		}
		u, ok := e.(interface{ Unwrap() error })
		if !ok {
			return fmt.Sprintf("%T", e)
		}
		e = u.Unwrap()
	}
	return "nil"
}
