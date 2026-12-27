package schema

import (
	"cmp"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

type Kind uint8

const (
	String Kind = iota
	Num
	Bool
	Null
	Unknown
	Enum
	Array
	Object
	Record
	Optional
	Nullable
	Default
	Pipe
	Transform
	Union
	Discriminated
	Upload
)

// Mode says what happens to the keys an object schema does not know.
type Mode uint8

const (
	Strip Mode = iota
	Strict
	Loose
)

// In says what an absent key means for a field.
type In uint8

const (
	InRequired In = iota
	InOptional
	InDefaulted
)

type Field struct {
	Name string
	S    *S
	In   In
	// OutOptional: the parsed object may lack the key.
	OutOptional bool
}

// S is one schema of the contract.
type S struct {
	K      Kind
	Msg    string
	Checks []Check
	Coerce bool
	// Values of an enum or literal.
	Values []any
	Fields []Field
	Mode   Mode
	// Elem of an array, a record's value, the inner schema of a wrapper, the first half of a pipe.
	Elem *S
	// Key of a record, the second half of a pipe.
	Next    *S
	Options []*S
	// Disc is the discriminator of a union.
	Disc    string
	Default string
	// InDefaulted: an optional around a schema with a default runs it for an absent value.
	InDefaulted bool
	Fn          func(v any, c *Ctx) any
	defOnce     sync.Once
	defValue    any
}

type Op uint8

const (
	OpMinLen Op = iota
	OpMaxLen
	OpLen
	OpGT
	OpGTE
	OpLT
	OpLTE
	OpInt
	OpRegex
	OpFormat
	OpURL
	OpTrim
	OpLower
	OpRefine
	OpSuper
)

type Check struct {
	Op    Op
	N     float64
	Re    string
	Msg   string
	Abort bool
	Path  []any
	// Test of a refinement: the value is fine when it returns true.
	Test func(v any) bool
	// Super adds issues itself.
	Super func(v any, c *Ctx)
}

// Issue is one thing that is wrong.
type Issue struct {
	Path        []any
	Message     string
	UnknownKeys []string
	kind        uint8
}

const (
	issAbort uint8 = iota
	issAbortExplicit
	issContinue
)

// Ctx collects issues for a refinement that adds its own.
type Ctx struct{ issues []Issue }

func (c *Ctx) Add(message string, path ...any) {
	c.issues = append(c.issues, Issue{Path: path, Message: message, kind: issContinue})
}

type payload struct {
	v       any
	issues  []Issue
	aborted bool
}

func (p *payload) add(kind uint8, msg string, path ...any) {
	p.issues = append(p.issues, Issue{Path: path, Message: msg, kind: kind})
}

func (p *payload) isAborted() bool {
	return p.aborted || slices.ContainsFunc(p.issues, func(i Issue) bool { return i.kind != issContinue })
}

func (p *payload) isExplicit() bool {
	return p.aborted || slices.ContainsFunc(p.issues, func(i Issue) bool { return i.kind == issAbortExplicit })
}

// Parse validates v and returns the parsed value (defaults filled in, text trimmed, ...) or the issues.
func (s *S) Parse(v any) (any, []Issue) {
	p := &payload{v: v}
	s.run(p)
	if len(p.issues) > 0 {
		return nil, p.issues
	}
	return p.v, nil
}

func typeName(v any) string {
	switch v := v.(type) {
	case nil:
		return "null"
	case undefined:
		return "undefined"
	case bool:
		return "boolean"
	case string:
		return "string"
	case float64:
		if math.IsNaN(v) {
			return "NaN"
		}
		if math.IsInf(v, 0) {
			return Number(v)
		}
		return "number"
	case []any:
		return "array"
	case *File:
		return "File"
	}
	return "object"
}

func (s *S) wrongType(p *payload, expected string) {
	p.add(issAbort, or(s.Msg, "Invalid input: expected "+expected+", received "+typeName(p.v)))
}

func or(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func (s *S) run(p *payload) {
	s.parse(p)
	if len(s.Checks) > 0 {
		s.check(p)
	}
}

func (s *S) parse(p *payload) {
	switch s.K {
	case String:
		if _, ok := p.v.(string); !ok {
			s.wrongType(p, "string")
		}
	case Num:
		if s.Coerce {
			p.v = ToNumber(p.v)
		}
		f, ok := p.v.(float64)
		if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
			s.wrongType(p, "number")
		}
	case Bool:
		if _, ok := p.v.(bool); !ok {
			s.wrongType(p, "boolean")
		}
	case Null:
		if p.v != nil {
			s.wrongType(p, "null")
		}
	case Upload:
		if _, ok := p.v.(*File); !ok {
			s.wrongType(p, "file")
		}
	case Unknown:
	case Enum:
		switch p.v.(type) {
		case string, float64, bool, nil:
			if slices.Contains(s.Values, p.v) {
				return
			}
		}
		if s.Msg != "" {
			p.add(issAbort, s.Msg)
		} else if len(s.Values) == 1 {
			p.add(issAbort, "Invalid input: expected "+primitive(s.Values[0]))
		} else {
			p.add(issAbort, "Invalid option: expected one of "+joinValues(s.Values, "|"))
		}
	case Array:
		in, ok := p.v.([]any)
		if !ok {
			s.wrongType(p, "array")
			return
		}
		// An array that is too long is refused before its items are read, as Zod does.
		for i := range s.Checks {
			c := &s.Checks[i]
			if (c.Op == OpMaxLen || c.Op == OpLen) && float64(len(in)) > c.N {
				exactly := ""
				if c.Op == OpLen {
					exactly = "exactly "
				}
				p.add(issAbortExplicit, s.msg(c, "Too big: expected array to have "+cmp.Or(exactly, "<=")+Number(c.N)+" items"))
				return
			}
		}
		out := make([]any, len(in))
		for i, item := range in {
			r := payload{v: item}
			s.Elem.run(&r)
			p.take(i, &r)
			out[i] = r.v
		}
		p.v = out
	case Object:
		s.object(p)
	case Record:
		s.record(p)
	case Optional:
		if p.v == Undefined {
			if !s.InDefaulted {
				return
			}
			r := payload{v: p.v}
			s.Elem.run(&r)
			if len(r.issues) == 0 {
				p.v = r.v
			}
			return
		}
		s.Elem.run(p)
	case Nullable:
		if p.v != nil {
			s.Elem.run(p)
		}
	case Default:
		if p.v != Undefined {
			s.Elem.run(p)
		}
		if p.v == Undefined {
			p.v = s.fallback()
		}
	case Pipe:
		s.Elem.run(p)
		if slices.ContainsFunc(p.issues, func(i Issue) bool { return i.UnknownKeys == nil }) {
			p.aborted = true
			return
		}
		s.Next.run(p)
	case Transform:
		c := Ctx{}
		p.v = s.Fn(p.v, &c)
		p.issues = append(p.issues, c.issues...)
	case Union:
		s.union(p)
	case Discriminated:
		o, ok := p.v.(*Obj)
		if !ok {
			s.wrongType(p, "object")
			return
		}
		tag := o.Get(s.Disc)
		for _, opt := range s.Options {
			if slices.Contains(opt.field(s.Disc).values(), tag) {
				opt.run(p)
				return
			}
		}
		names := []string{}
		for _, opt := range s.Options {
			for _, v := range opt.field(s.Disc).values() {
				names = append(names, "'"+strings.Trim(primitive(v), `"`)+"'")
			}
		}
		p.add(issAbort, or(s.Msg, "Invalid discriminator value. Expected "+strings.Join(names, " | ")), s.Disc)
	}
}

func (s *S) field(name string) *S {
	for s.K == Pipe || s.K == Optional || s.K == Nullable || s.K == Default {
		s = s.Elem
	}
	for i := range s.Fields {
		if s.Fields[i].Name == name {
			return s.Fields[i].S
		}
	}
	return &S{}
}

func (s *S) values() []any {
	for s.K == Pipe || s.K == Optional || s.K == Nullable || s.K == Default {
		s = s.Elem
	}
	return s.Values
}

func (s *S) fallback() any {
	s.defOnce.Do(func() {
		v, err := ParseJSON([]byte(s.Default))
		if err != nil {
			panic("schema: bad default " + s.Default)
		}
		s.defValue = v
	})
	return s.defValue
}

// take moves the issues of a part into the whole.
func (p *payload) take(key any, r *payload) {
	for _, i := range r.issues {
		i.Path = append([]any{key}, i.Path...)
		p.issues = append(p.issues, i)
	}
}

func (s *S) object(p *payload) {
	in, ok := p.v.(*Obj)
	if !ok {
		s.wrongType(p, "object")
		return
	}
	out := &Obj{M: make(map[string]any, len(in.Keys)), Keys: make([]string, 0, len(in.Keys))}
	p.v = out
	for i := range s.Fields {
		f := &s.Fields[i]
		v, present := in.M[f.Name]
		if !present {
			if f.OutOptional && f.In == InOptional {
				continue
			}
			v = Undefined
		}
		r := payload{v: v}
		f.S.run(&r)
		if len(r.issues) > 0 {
			if f.In != InRequired && f.OutOptional && !present {
				continue
			}
			p.take(f.Name, &r)
		}
		if !present && f.In == InRequired {
			if len(r.issues) == 0 {
				p.add(issAbort, "Invalid input: expected nonoptional, received undefined", f.Name)
			}
			continue
		}
		if r.v != Undefined {
			out.Set(f.Name, r.v)
		}
	}
	if s.Mode == Strip {
		return
	}
	var unknown []string
	for _, k := range in.Keys {
		if slices.ContainsFunc(s.Fields, func(f Field) bool { return f.Name == k }) {
			continue
		}
		if s.Mode == Strict {
			unknown = append(unknown, k)
		} else {
			out.Set(k, in.M[k])
		}
	}
	p.unrecognized(s, unknown)
}

func (p *payload) unrecognized(s *S, unknown []string) {
	if len(unknown) == 0 {
		return
	}
	names := make([]string, len(unknown))
	for i, k := range unknown {
		names[i] = `"` + k + `"`
	}
	plural := ""
	if len(unknown) > 1 {
		plural = "s"
	}
	p.issues = append(p.issues, Issue{
		Message:     or(s.Msg, "Unrecognized key"+plural+": "+strings.Join(names, ", ")),
		UnknownKeys: unknown,
		kind:        issContinue,
	})
}

func (s *S) record(p *payload) {
	in, ok := p.v.(*Obj)
	if !ok {
		s.wrongType(p, "record")
		return
	}
	out := NewObj()
	p.v = out
	if keys := s.Next.values(); s.Next.K == Enum {
		for _, k := range keys {
			key := k.(string)
			r := payload{v: in.Get(key)}
			s.Elem.run(&r)
			p.take(key, &r)
			out.Set(key, r.v)
		}
		var unknown []string
		for _, k := range in.Keys {
			if !slices.Contains(keys, any(k)) {
				unknown = append(unknown, k)
			}
		}
		p.unrecognized(s, unknown)
		return
	}
	for _, key := range in.Keys {
		kr := payload{v: key}
		s.Next.run(&kr)
		if len(kr.issues) > 0 {
			p.add(issAbort, or(s.Msg, "Invalid key in record"), key)
			continue
		}
		r := payload{v: in.M[key]}
		s.Elem.run(&r)
		p.take(key, &r)
		out.Set(kr.v.(string), r.v)
	}
}

func (s *S) union(p *payload) {
	var open *payload
	count := 0
	for _, opt := range s.Options {
		r := &payload{v: p.v}
		opt.run(r)
		if len(r.issues) == 0 {
			p.v = r.v
			return
		}
		if !r.isAborted() {
			open = r
			count++
		}
	}
	if count == 1 {
		p.v = open.v
		p.issues = append(p.issues, open.issues...)
		return
	}
	p.add(issAbort, or(s.Msg, "Invalid input"))
}

func primitive(v any) string {
	switch v := v.(type) {
	case string:
		return `"` + v + `"`
	case float64:
		return Number(v)
	case bool:
		return strconv.FormatBool(v)
	case nil:
		return "null"
	}
	return "undefined"
}

func joinValues(vs []any, sep string) string {
	out := make([]string, len(vs))
	for i, v := range vs {
		out[i] = primitive(v)
	}
	return strings.Join(out, sep)
}

func sized(v any) (n int, origin, unit string, ok bool) {
	switch v := v.(type) {
	case string:
		return Len(v), "string", "characters", true
	case []any:
		return len(v), "array", "items", true
	}
	return 0, "", "", false
}

var regexes sync.Map

func matches(pattern, s string) bool {
	re, ok := regexes.Load(pattern)
	if !ok {
		re, _ = regexes.LoadOrStore(pattern, regexp.MustCompile(pattern))
	}
	return re.(*regexp.Regexp).MatchString(s)
}

func (s *S) check(p *payload) {
	for i := range s.Checks {
		c := &s.Checks[i]
		kind := issContinue
		if c.Abort {
			kind = issAbortExplicit
		}
		if c.Op <= OpLen {
			if p.isExplicit() {
				continue
			}
			n, origin, unit, ok := sized(p.v)
			if !ok {
				continue
			}
			limit := Number(c.N)
			switch {
			case c.Op == OpMinLen && float64(n) < c.N:
				p.add(kind, s.msg(c, "Too small: expected "+origin+" to have >="+limit+" "+unit))
			case c.Op == OpMaxLen && float64(n) > c.N:
				p.add(kind, s.msg(c, "Too big: expected "+origin+" to have <="+limit+" "+unit))
			case c.Op == OpLen && float64(n) < c.N:
				p.add(kind, s.msg(c, "Too small: expected "+origin+" to have exactly "+limit+" "+unit))
			case c.Op == OpLen && float64(n) > c.N:
				p.add(kind, s.msg(c, "Too big: expected "+origin+" to have exactly "+limit+" "+unit))
			}
			continue
		}
		if p.isAborted() {
			continue
		}
		str, _ := p.v.(string)
		num, _ := p.v.(float64)
		limit := Number(c.N)
		switch c.Op {
		case OpTrim:
			p.v = Trim(str)
		case OpLower:
			p.v = strings.ToLower(str)
		case OpGT:
			if num <= c.N {
				p.add(kind, s.msg(c, "Too small: expected number to be >"+limit))
			}
		case OpGTE:
			if num < c.N {
				p.add(kind, s.msg(c, "Too small: expected number to be >="+limit))
			}
		case OpLT:
			if num >= c.N {
				p.add(kind, s.msg(c, "Too big: expected number to be <"+limit))
			}
		case OpLTE:
			if num > c.N {
				p.add(kind, s.msg(c, "Too big: expected number to be <="+limit))
			}
		case OpInt:
			if num != math.Trunc(num) {
				p.add(issAbortExplicit, s.msg(c, "Invalid input: expected int, received number"))
			} else if num > 1<<53-1 {
				p.add(kind, s.msg(c, "Too big: expected int to be <=9007199254740991"))
			} else if num < -(1<<53 - 1) {
				p.add(kind, s.msg(c, "Too small: expected int to be >=-9007199254740991"))
			}
		case OpRegex, OpFormat:
			if !matches(c.Re, str) {
				p.add(kind, s.msg(c, "Invalid string: must match pattern /"+c.Re+"/"))
			}
		case OpURL:
			t := Trim(str)
			u, ok := ParseURL(t)
			lower := strings.ToLower(t)
			// Without a protocol pattern of its own it is a web address, written with `://`.
			web := c.Re == "" && (strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://"))
			if !ok || !(web && (u.Scheme == "http" || u.Scheme == "https") || c.Re != "" && matches(c.Re, u.Scheme)) {
				p.add(kind, s.msg(c, "Invalid URL"))
			} else {
				p.v = strings.NewReplacer("\t", "", "\n", "", "\r", "").Replace(t)
			}
		case OpRefine:
			if !c.Test(p.v) {
				p.add(kind, s.msg(c, "Invalid input"), c.Path...)
			}
		case OpSuper:
			x := Ctx{}
			c.Super(p.v, &x)
			p.issues = append(p.issues, x.issues...)
		}
	}
}

func (s *S) msg(c *Check, text string) string {
	if c.Msg != "" {
		return c.Msg
	}
	return or(s.Msg, text)
}

var hostRE = regexp.MustCompile(`^[^\x00-\x20#%/:<>?@\[\\\]^|\x7f]+$`)

// ParseURL accepts the web addresses that `new URL()` accepts.
func ParseURL(s string) (*url.URL, bool) {
	s = strings.NewReplacer("\t", "", "\n", "", "\r", "").Replace(strings.Trim(s, "\x00\x01\x02\x03\x04\x05\x06\x07\x08\t\n\v\f\r\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f "))
	scheme, rest, ok := strings.Cut(s, ":")
	if !ok {
		return nil, false
	}
	scheme = strings.ToLower(scheme)
	if scheme == "http" || scheme == "https" {
		rest = strings.TrimLeft(strings.ReplaceAll(rest, `\`, "/"), "/")
		cut := strings.IndexAny(rest, "/?#")
		authority, tail := rest, ""
		if cut >= 0 {
			authority, tail = rest[:cut], rest[cut:]
		}
		u := &url.URL{Scheme: scheme}
		if at := strings.LastIndex(authority, "@"); at >= 0 {
			name, pw, has := strings.Cut(authority[:at], ":")
			if has {
				u.User = url.UserPassword(name, pw)
			} else {
				u.User = url.User(name)
			}
			authority = authority[at+1:]
		}
		host, port := authority, ""
		if strings.HasPrefix(host, "[") {
			end := strings.IndexByte(host, ']')
			if end < 0 {
				return nil, false
			}
			host, port = authority[:end+1], strings.TrimPrefix(authority[end+1:], ":")
		} else if i := strings.LastIndexByte(host, ':'); i >= 0 {
			host, port = authority[:i], authority[i+1:]
			if decoded, err := url.PathUnescape(host); err == nil {
				host = decoded
			}
			if !hostRE.MatchString(host) {
				return nil, false
			}
		} else if decoded, err := url.PathUnescape(host); err != nil || !hostRE.MatchString(decoded) {
			return nil, false
		} else {
			host = decoded
		}
		if host == "" {
			return nil, false
		}
		if port != "" {
			n, err := strconv.ParseUint(port, 10, 16)
			if err != nil {
				return nil, false
			}
			if !(scheme == "http" && n == 80) && !(scheme == "https" && n == 443) {
				host += ":" + strconv.FormatUint(n, 10)
			}
		}
		u.Host = strings.ToLower(host)
		path, frag, _ := strings.Cut(tail, "#")
		path, query, _ := strings.Cut(path, "?")
		u.Path, u.RawQuery, u.Fragment = path, query, frag
		return u, true
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme == "" {
		return nil, false
	}
	return u, true
}
