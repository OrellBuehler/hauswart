// Package logs writes one JSON object per line. Never pass names, addresses, document contents or tokens.
package logs

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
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

// Observe sees every line with its level (info, warn or error). Only the server under the tests sets it.
var Observe func(level string, line []byte)

func write(w io.Writer, level, event string, fields []any) {
	mu.Lock()
	defer mu.Unlock()
	var line bytes.Buffer
	enc := jsontext.NewEncoder(&line)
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
	if Observe != nil {
		Observe(level, line.Bytes())
	}
	w.Write(line.Bytes())
}

// Verbose writes the text of errors, too, on a line of its own that Observe does not see. Only the server under the tests sets it.
var Verbose bool

// Info writes an event with its fields, given as name and value in turn.
func Info(event string, fields ...any) { write(out, "info", event, fields) }

// Warn is Info for something that needs attention.
func Warn(event string, fields ...any) { write(bad, "warn", event, fields) }

// Failed is Error for something that went wrong without an error to name.
func Failed(event string, fields ...any) { write(bad, "error", event, fields) }

// Error logs that something failed: what kind of error (and its number, as SQLite's have one), never its text, which can
// hold what a person wrote.
func Error(event string, err error, fields ...any) {
	fields = append(fields, "name", Kind(err))
	var numbered interface{ Code() int }
	if errors.As(err, &numbered) {
		fields = append(fields, "code", numbered.Code())
	}
	write(bad, "error", event, fields)
	if Verbose && err != nil {
		mu.Lock()
		defer mu.Unlock()
		fmt.Fprintf(bad, "\t%s: %v\n", event, err)
	}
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
	for {
		if k, ok := err.(interface{ Kind() string }); ok {
			return k.Kind()
		}
		cause := errors.Unwrap(err)
		if cause == nil {
			return fmt.Sprintf("%T", err)
		}
		err = cause
	}
}
