// Command zodcheck validates JSON lines from standard input with the generated schemas, for scripts/check-go-schemas.ts,
// which compares the answers with Zod's: the parsed value as it is, and decoded into the Go type of the request.
package main

import (
	"bufio"
	"encoding/json/v2"
	"fmt"
	"os"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func files(v any) any {
	switch v := v.(type) {
	case *schema.Obj:
		if f, ok := v.Get("$file").(string); ok {
			return &schema.File{Name: f, Type: "text/plain", Bytes: []byte(f)}
		}
		for _, k := range v.Keys {
			v.Set(k, files(v.M[k]))
		}
	case []any:
		for i := range v {
			v[i] = files(v[i])
		}
	}
	return v
}

func main() {
	byID := map[string]contract.AnyEndpoint{}
	for _, e := range contract.Endpoints {
		byID[e.Info().ID] = e
	}
	asMarker := json.WithMarshalers(json.MarshalFunc(func(f *schema.File) ([]byte, error) {
		return json.Marshal(map[string]string{"$file": f.Name})
	}))
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(nil, 1<<26)
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	for in.Scan() {
		line, err := schema.ParseJSON(in.Bytes())
		if err != nil {
			panic(err)
		}
		req := line.(*schema.Obj)
		e, part := byID[req.Get("id").(string)], req.Get("part").(string)
		m := e.Info()
		s := map[string]*schema.S{"params": m.Params, "query": m.Query, "body": m.Body}[part]
		answer := struct {
			Data   any          `json:"data,omitzero"`
			Typed  any          `json:"typed,omitzero"`
			Issues *schema.Flat `json:"issues,omitzero"`
		}{}
		data, issues := s.Parse(files(req.Get("value")))
		if len(issues) > 0 {
			flat := schema.Flatten(issues)
			answer.Issues = &flat
		} else {
			answer.Data, answer.Typed = data, e.New(part)
			if err := schema.Decode(data, answer.Typed); err != nil {
				panic(fmt.Errorf("%s: %w", in.Bytes(), err))
			}
		}
		b, err := json.Marshal(answer, asMarker)
		if err != nil {
			panic(fmt.Errorf("%s: %w", in.Bytes(), err))
		}
		out.Write(b)
		out.WriteByte('\n')
	}
	if err := in.Err(); err != nil {
		panic(err)
	}
}
