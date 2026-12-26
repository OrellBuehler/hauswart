package mcp

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"math"
	"net/http"
	"runtime/debug"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// protocols are the versions of MCP the server speaks, the newest first.
var protocols = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"}

const maxBatch = 100

const (
	methodNotFound = -32601
	internalError  = -32603
)

// problem is why a request has no result.
type problem struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type response struct {
	Version string         `json:"jsonrpc"`
	ID      any            `json:"id"`
	Result  jsontext.Value `json:"result,omitzero"`
	Error   *problem       `json:"error,omitempty"`
}

// message is one JSON-RPC message of a client.
type message struct {
	// id of a request: a string or a whole number; nil for a notification.
	id     any
	method string
	// params is schema.Undefined when there are none.
	params any
	// reply answers a request of the server, which sends none.
	reply bool
}

// parseMessage reads a message as strictly as the schemas of the MCP SDK do.
func parseMessage(v any) (message, bool) {
	o, ok := v.(*schema.Obj)
	if !ok || o.Get("jsonrpc") != "2.0" {
		return message{}, false
	}
	only := func(keys ...string) bool {
		return !slices.ContainsFunc(o.Keys, func(k string) bool { return k != "jsonrpc" && !slices.Contains(keys, k) })
	}
	id := o.Get("id")
	validID := func() bool {
		switch id := id.(type) {
		case string:
			return true
		case float64:
			return id == math.Trunc(id) && math.Abs(id) < 1<<53
		}
		return false
	}
	switch {
	case o.Has("method"):
		m := message{params: schema.Undefined}
		m.method, ok = o.Get("method").(string)
		if o.Has("params") {
			params, isMap := o.Get("params").(*schema.Obj)
			ok = ok && isMap && (!params.Has("_meta") || isObject(params.Get("_meta")))
			m.params = params
		}
		if o.Has("id") {
			m.id = id
			ok = ok && validID()
		}
		return m, ok && only("id", "method", "params")
	case o.Has("result"):
		return message{reply: true}, validID() && isObject(o.Get("result")) && only("id", "result")
	case o.Has("error"):
		e, ok := o.Get("error").(*schema.Obj)
		if !ok {
			return message{}, false
		}
		code, isNumber := e.Get("code").(float64)
		_, isText := e.Get("message").(string)
		return message{reply: true}, isNumber && code == math.Trunc(code) && isText && (!o.Has("id") || validID()) && only("id", "error")
	}
	return message{}, false
}

func isObject(v any) bool {
	_, ok := v.(*schema.Obj)
	return ok
}

// shapeIssue is one problem of a request's parameters, as the SDK writes it.
type shapeIssue struct {
	Expected string   `json:"expected"`
	Code     string   `json:"code"`
	Path     []string `json:"path"`
	Message  string   `json:"message"`
}

type shape []shapeIssue

// need notes what is wrong when a member of the parameters is not of a kind, and returns it when it is.
func (s *shape) need(o *schema.Obj, kind string, path ...string) any {
	v := schema.Undefined
	if len(path) == 0 {
		v = o
		if o == nil {
			v = schema.Undefined
		}
	} else if o.Has(path[len(path)-1]) {
		v = o.Get(path[len(path)-1])
	}
	received := "object"
	switch v.(type) {
	case nil:
		received = "null"
	case bool:
		received = "boolean"
	case float64:
		received = "number"
	case string:
		received = "string"
	case []any:
		received = "array"
	}
	if v == schema.Undefined {
		received = "undefined"
	}
	if received == kind || kind == "record" && received == "object" {
		return v
	}
	*s = append(*s, shapeIssue{kind, "invalid_type", append([]string{"params"}, path...), "Invalid input: expected " + kind + ", received " + received})
	return nil
}

func (s shape) error() *problem {
	if len(s) == 0 {
		return nil
	}
	text, err := json.Marshal(s, jsontext.WithIndent("  "))
	if err != nil {
		text = []byte("Invalid params")
	}
	return &problem{Code: internalError, Message: string(text)}
}

// initialization says whether a message is a complete `initialize` request.
func initialization(m message) bool {
	if m.method != "initialize" || m.id == nil {
		return false
	}
	_, problem := initializeParams(m.params)
	return problem == nil
}

func initializeParams(v any) (version string, problem *problem) {
	var s shape
	params, _ := v.(*schema.Obj)
	if s.need(params, "object") == nil {
		return "", s.error()
	}
	version, _ = s.need(params, "string", "protocolVersion").(string)
	s.need(params, "object", "capabilities")
	if info, ok := s.need(params, "object", "clientInfo").(*schema.Obj); ok {
		s.need(info, "string", "clientInfo", "name")
		s.need(info, "string", "clientInfo", "version")
	}
	return version, s.error()
}

func (srv *Server) dispatch(ctx context.Context, m message) (any, *problem) {
	params, _ := m.params.(*schema.Obj)
	switch m.method {
	case "initialize":
		version, problem := initializeParams(m.params)
		if problem != nil {
			return nil, problem
		}
		if !slices.Contains(protocols, version) {
			version = protocols[0]
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": true}},
			"serverInfo":      map[string]any{"name": "hauswart", "version": srv.version},
			"instructions":    srv.instructions(),
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		var s shape
		if params != nil && params.Has("cursor") {
			s.need(params, "string", "cursor")
		}
		list := make([]any, len(srv.tools))
		for i, t := range srv.tools {
			list[i] = t.listed()
		}
		return map[string]any{"tools": list}, s.error()
	case "tools/call":
		var s shape
		if s.need(params, "object") == nil {
			return nil, s.error()
		}
		if params.Has("task") {
			s.need(params, "object", "task")
		}
		name, _ := s.need(params, "string", "name").(string)
		args := schema.NewObj()
		if params.Has("arguments") {
			args, _ = s.need(params, "record", "arguments").(*schema.Obj)
		}
		if problem := s.error(); problem != nil {
			return nil, problem
		}
		if params.Has("task") {
			return nil, &problem{Code: internalError, Message: "Server does not support task creation (required for tools/call)"}
		}
		return srv.call(ctx, name, args), nil
	}
	return nil, &problem{Code: methodNotFound, Message: "Method not found"}
}

func (srv *Server) call(ctx context.Context, name string, args *schema.Obj) (out map[string]any) {
	i := slices.IndexFunc(srv.tools, func(t *tool) bool { return t.name == name })
	if i < 0 {
		return failed("MCP error -32602: Tool " + name + " not found")
	}
	// The stdio server must outlive a mistake in one tool.
	defer func() {
		if p := recover(); p != nil {
			logs.Warn("mcp.panic", "tool", name, "stack", string(debug.Stack()))
			out = failed("Error [internal]: Internal server error")
		}
	}()
	s := srv.base
	s.ctx = ctx
	return s.run(srv.tools[i], args)
}

// handle answers a request; nil for a notification or a reply, which get none.
func (srv *Server) handle(ctx context.Context, m message) []byte {
	if m.reply || m.id == nil {
		return nil
	}
	answer := response{Version: "2.0", ID: m.id}
	result, problem := srv.dispatch(ctx, m)
	var err error
	if problem != nil {
		answer.Error = problem
	} else {
		answer.Result, err = json.Marshal(result, json.Deterministic(true))
	}
	var out []byte
	if err == nil {
		out, err = json.Marshal(answer)
	}
	if err != nil {
		logs.Error("mcp.encode", err, "method", m.method)
		return nil
	}
	return out
}

// Post answers the body of one POST as the Streamable HTTP transport does without sessions and streams: the status and
// the JSON to send, or why the transport refuses the request.
func (srv *Server) Post(ctx context.Context, header http.Header, body []byte) (status int, answer []byte, refusal string) {
	accept := strings.Join(header.Values("Accept"), ", ")
	if !strings.Contains(accept, "application/json") || !strings.Contains(accept, "text/event-stream") {
		return http.StatusNotAcceptable, nil, "Not Acceptable: Client must accept both application/json and text/event-stream"
	}
	raw, err := schema.ParseJSON(body)
	if err != nil {
		return http.StatusBadRequest, nil, "Parse error: Invalid JSON"
	}
	batch, ok := raw.([]any)
	if !ok {
		batch = []any{raw}
	}
	if len(batch) > maxBatch {
		return http.StatusBadRequest, nil, "Invalid Request: Batch must not exceed 100 messages"
	}
	messages := make([]message, len(batch))
	for i, v := range batch {
		if messages[i], ok = parseMessage(v); !ok {
			return http.StatusBadRequest, nil, "Parse error: Invalid JSON-RPC message"
		}
	}
	if slices.ContainsFunc(messages, initialization) {
		if len(messages) > 1 {
			return http.StatusBadRequest, nil, "Invalid Request: Only one initialization request is allowed"
		}
	} else if version := header.Get("Mcp-Protocol-Version"); len(header.Values("Mcp-Protocol-Version")) > 0 && !slices.Contains(protocols, version) {
		return http.StatusBadRequest, nil,
			"Bad Request: Unsupported protocol version: " + version + " (supported versions: " + strings.Join(protocols, ", ") + ")"
	}
	var responses [][]byte
	requests := 0
	for _, m := range messages {
		if !m.reply && m.id != nil {
			requests++
			if out := srv.handle(ctx, m); out != nil {
				responses = append(responses, out)
			}
		}
	}
	switch {
	case requests == 0:
		return http.StatusAccepted, nil, ""
	case len(responses) == 1:
		return http.StatusOK, responses[0], ""
	}
	return http.StatusOK, slices.Concat([]byte("["), bytes.Join(responses, []byte(",")), []byte("]")), ""
}
