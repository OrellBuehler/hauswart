package mcp

import (
	"fmt"
	"reflect"
	"strings"

	"github.com/orellbuehler/hauswart/internal/schema"
)

// mode is how a tool touches the household's data: it fixes the annotations and the scope the token needs.
type mode int

const (
	// reading changes nothing.
	reading mode = iota
	// creating adds a record; repeating it adds another.
	creating
	// updating changes records; repeating it with the same input changes nothing more.
	updating
	// undoing revokes a record; repeating it is harmless.
	undoing
)

type tool struct {
	name, title, description string
	mode                     mode
	// scopes the token needs; by default read for a reading tool, write for the others.
	scopes []string
	input  fields
	run    runner
}

// runner is a handler together with the struct its arguments are decoded into.
type runner struct {
	in   reflect.Type
	call func(s *session, args any) (result, error)
}

func handle[I any](fn func(s *session, in I) (result, error)) runner {
	return runner{reflect.TypeFor[I](), func(s *session, args any) (result, error) {
		var in I
		if err := schema.Decode(args, &in); err != nil {
			return result{}, err
		}
		return fn(s, in)
	}}
}

// result is what a tool answers: one line for the reader, the data as JSON, and perhaps media that follows the text.
type result struct {
	summary string
	data    any
	media   []any
}

func (t *tool) needs() []string {
	if t.scopes != nil {
		return t.scopes
	}
	if t.mode == reading {
		return []string{"read"}
	}
	return []string{"write"}
}

// listed is the tool as tools/list shows it.
func (t *tool) listed() map[string]any {
	annotations := map[string]any{"title": t.title, "readOnlyHint": t.mode == reading, "openWorldHint": false}
	if t.mode != reading {
		annotations["destructiveHint"] = t.mode == undoing
		annotations["idempotentHint"] = t.mode != creating
	}
	input := object(t.input).js
	input["$schema"] = "http://json-schema.org/draft-07/schema#"
	return map[string]any{
		"name":        t.name,
		"title":       t.title,
		"description": t.description,
		"inputSchema": input,
		"annotations": annotations,
		"execution":   map[string]any{"taskSupport": "forbidden"},
	}
}

func textContent(text string) map[string]any { return map[string]any{"type": "text", "text": text} }

func failed(text string) map[string]any {
	return map[string]any{"content": []any{textContent(text)}, "isError": true}
}

// run checks the arguments, runs the tool and writes its result.
func (s *session) run(t *tool, args any) map[string]any {
	parsed, issues := object(t.input).s.Parse(args)
	if len(issues) > 0 {
		return failed(fmt.Sprintf("MCP error -32602: Input validation error: Invalid arguments for tool %s: %s", t.name, describeIssues(issues)))
	}
	out, err := t.run.call(s, parsed)
	var body string
	if err == nil {
		body, err = compact(out.data)
	}
	if err != nil {
		code, message := describe(err)
		return failed("Error [" + code + "]: " + message)
	}
	return map[string]any{"content": append([]any{textContent(out.summary + "\n\n" + body)}, out.media...)}
}

func describeIssues(issues []schema.Issue) string {
	lines := make([]string, len(issues))
	for i, issue := range issues {
		lines[i] = issue.Message
		var path strings.Builder
		for _, p := range issue.Path {
			switch key := p.(type) {
			case int:
				fmt.Fprintf(&path, "[%d]", key)
			default:
				if path.Len() > 0 {
					path.WriteByte('.')
				}
				fmt.Fprint(&path, key)
			}
		}
		if path.Len() > 0 {
			lines[i] += " at " + path.String()
		}
	}
	return strings.Join(lines, "\n")
}
