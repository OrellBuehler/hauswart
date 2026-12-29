package db

import (
	"crypto/rand"
	"database/sql"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"math"
	"reflect"
	"slices"
	"sort"
	"strings"

	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// Row is a generated row type (through its pointer).
type Row interface {
	Table() *Table
	Fields() []any
}

// Cols is the column list of the table in the order a row type is scanned, each with the alias: `t.id, t.title, ...`.
func (t *Table) Cols(alias string) string {
	var b strings.Builder
	for i, c := range t.Columns {
		if i > 0 {
			b.WriteString(", ")
		}
		if alias != "" {
			b.WriteString(alias)
			b.WriteByte('.')
		}
		b.WriteString(c.Name)
	}
	return b.String()
}

func (t *Table) column(name string) *Column {
	for i := range t.Columns {
		if t.Columns[i].Name == name {
			return &t.Columns[i]
		}
	}
	return nil
}

func tableOf[T any]() *Table {
	row, ok := any(new(T)).(Row)
	if !ok {
		panic(fmt.Sprintf("%T is not a row type", *new(T)))
	}
	return row.Table()
}

type list struct{ values []any }

// In expands a `?` to as many as there are values: `WHERE id IN (?)`. With no values the list is empty, so `IN (?)` is
// false and `NOT IN (?)` true.
func In[T any](values []T) any {
	out := make([]any, len(values))
	for i, v := range values {
		out[i] = v
	}
	return list{out}
}

// JSON is a value to be stored as JSON text.
type JSON struct{ V any }

func bindArgs(query string, args []any) (string, []any, error) {
	out := make([]any, 0, len(args))
	hasList := false
	for _, a := range args {
		if _, ok := a.(list); ok {
			hasList = true
		}
	}
	if !hasList {
		for _, a := range args {
			v, err := value(a)
			if err != nil {
				return "", nil, err
			}
			out = append(out, v)
		}
		return query, out, nil
	}
	var b strings.Builder
	quote := rune(0)
	n := 0
	for _, r := range query {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			}
		case r == '\'' || r == '"':
			quote = r
		case r == '?':
			if n >= len(args) {
				return "", nil, fmt.Errorf("more placeholders than arguments [%s]", query)
			}
			if l, ok := args[n].(list); ok {
				n++
				for i, item := range l.values {
					if i > 0 {
						b.WriteByte(',')
					}
					b.WriteByte('?')
					v, err := value(item)
					if err != nil {
						return "", nil, err
					}
					out = append(out, v)
				}
				continue
			}
			v, err := value(args[n])
			if err != nil {
				return "", nil, err
			}
			out = append(out, v)
			n++
		}
		b.WriteRune(r)
	}
	if n != len(args) {
		return "", nil, fmt.Errorf("%d arguments for %d placeholders [%s]", len(args), n, query)
	}
	return b.String(), out, nil
}

// value turns a Go value into one SQLite stores: nil pointers are NULL, booleans 0 and 1, instants milliseconds.
func value(v any) (any, error) {
	switch v := v.(type) {
	case nil, string, int64, float64, []byte:
		return v, nil
	case int:
		return int64(v), nil
	case bool:
		if v {
			return int64(1), nil
		}
		return int64(0), nil
	case dates.Instant:
		return int64(v), nil
	case JSON:
		return encodeJSON(v.V)
	}
	rv := reflect.ValueOf(v)
	switch rv.Kind() {
	case reflect.Pointer:
		if rv.IsNil() {
			return nil, nil
		}
		return value(rv.Elem().Interface())
	case reflect.String:
		return rv.String(), nil
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return rv.Int(), nil
	case reflect.Float32, reflect.Float64:
		return rv.Float(), nil
	}
	return nil, fmt.Errorf("a %T cannot be stored; wrap it in db.JSON", v)
}

func encodeJSON(v any) (any, error) {
	if j, ok := v.(JSON); ok {
		return encodeJSON(j.V)
	}
	rv := reflect.ValueOf(v)
	if !rv.IsValid() {
		return nil, nil
	}
	switch rv.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Map, reflect.Interface:
		if rv.IsNil() {
			return nil, nil
		}
	}
	if raw, ok := v.(jsontext.Value); ok {
		return string(raw), nil
	}
	b, err := json.Marshal(v, json.Deterministic(true))
	return string(b), err
}

func assign(dst any, src any) error {
	mismatch := func() error { return fmt.Errorf("cannot read a %T into a %T", src, dst) }
	if src == nil {
		switch d := dst.(type) {
		case *string:
			*d = ""
		case *int64, *float64, *bool, *dates.Instant, *int:
			reflect.ValueOf(dst).Elem().SetZero()
		default:
			reflect.ValueOf(dst).Elem().SetZero()
		}
		return nil
	}
	switch d := dst.(type) {
	case *string:
		switch s := src.(type) {
		case string:
			*d = s
		case []byte:
			*d = string(s)
		case int64, float64:
			*d = fmt.Sprint(s)
		default:
			return mismatch()
		}
	case **string:
		*d = new(string)
		return assign(*d, src)
	case *int64:
		n, ok := integer(src)
		if !ok {
			return mismatch()
		}
		*d = n
	case *int:
		n, ok := integer(src)
		if !ok {
			return mismatch()
		}
		*d = int(n)
	case **int64:
		*d = new(int64)
		return assign(*d, src)
	case *dates.Instant:
		n, ok := integer(src)
		if !ok {
			return mismatch()
		}
		*d = dates.Instant(n)
	case **dates.Instant:
		*d = new(dates.Instant)
		return assign(*d, src)
	case *float64:
		switch s := src.(type) {
		case float64:
			*d = s
		case int64:
			*d = float64(s)
		default:
			return mismatch()
		}
	case **float64:
		*d = new(float64)
		return assign(*d, src)
	case *bool:
		n, ok := integer(src)
		if !ok {
			return mismatch()
		}
		*d = n != 0
	case **bool:
		*d = new(bool)
		return assign(*d, src)
	case *any:
		*d = src
	default:
		// Everything else is a JSON column.
		var text []byte
		switch s := src.(type) {
		case string:
			text = []byte(s)
		case []byte:
			text = s
		default:
			return mismatch()
		}
		if raw, ok := dst.(*jsontext.Value); ok {
			*raw = append((*raw)[:0], text...)
			return nil
		}
		if err := json.Unmarshal(text, dst); err != nil {
			return fmt.Errorf("a stored %T is not valid JSON of its type", dst)
		}
	}
	return nil
}

// integer cuts a fraction off: SQLite's own `unixepoch('subsec') * 1000` can leave one in a timestamp.
func integer(src any) (int64, bool) {
	switch s := src.(type) {
	case int64:
		return s, true
	case float64:
		return int64(math.Trunc(s)), true
	case bool:
		if s {
			return 1, true
		}
		return 0, true
	}
	return 0, false
}

// target fills one field of a result from a run of columns.
type target struct {
	width int
	fill  func(src []any) error
}

func fillAll(fields []any, src []any) error {
	for i, f := range fields {
		if err := assign(f, src[i]); err != nil {
			return err
		}
	}
	return nil
}

// targets says how a result type takes the columns of a row: a row type takes its own columns, a struct each field in
// turn (a pointer to a row type stays nil when all its columns are NULL, for a LEFT JOIN), anything else one column.
func targets(v reflect.Value) []target {
	if embeds(v.Type()) {
		return structTargets(v)
	}
	if row, ok := v.Addr().Interface().(Row); ok {
		return []target{{len(row.Table().Columns), func(src []any) error { return fillAll(row.Fields(), src) }}}
	}
	if v.Kind() == reflect.Pointer {
		if row, ok := reflect.New(v.Type().Elem()).Interface().(Row); ok {
			return []target{{len(row.Table().Columns), func(src []any) error {
				for _, s := range src {
					if s != nil {
						v.Set(reflect.ValueOf(row))
						return fillAll(row.Fields(), src)
					}
				}
				return nil
			}}}
		}
	}
	if v.Kind() == reflect.Struct {
		return structTargets(v)
	}
	return fieldTargets(v)
}

// embeds: a struct around a row type has the methods of that row, but more columns.
func embeds(t reflect.Type) bool {
	if t.Kind() != reflect.Struct {
		return false
	}
	for i := range t.NumField() {
		if t.Field(i).Anonymous {
			return true
		}
	}
	return false
}

func structTargets(v reflect.Value) []target {
	var out []target
	for i := range v.NumField() {
		if v.Type().Field(i).Anonymous {
			out = append(out, targets(v.Field(i))...)
		} else {
			out = append(out, fieldTargets(v.Field(i))...)
		}
	}
	return out
}

func fieldTargets(v reflect.Value) []target {
	if _, ok := v.Addr().Interface().(Row); ok {
		return targets(v)
	}
	if v.Kind() == reflect.Pointer {
		if _, ok := v.Interface().(Row); ok {
			return targets(v)
		}
	}
	dst := v.Addr().Interface()
	return []target{{1, func(src []any) error { return assign(dst, src[0]) }}}
}

func scan(rows *sql.Rows, dst reflect.Value, buf, ptrs []any) error {
	if err := rows.Scan(ptrs...); err != nil {
		return err
	}
	at := 0
	for _, t := range targets(dst) {
		if at+t.width > len(buf) {
			return fmt.Errorf("%s needs more than the %d columns of the query", dst.Type(), len(buf))
		}
		if err := t.fill(buf[at : at+t.width]); err != nil {
			names, _ := rows.Columns()
			return fmt.Errorf("column %s: %w", names[at], err)
		}
		at += t.width
	}
	if at != len(buf) {
		return fmt.Errorf("%s takes %d columns, the query has %d", dst.Type(), at, len(buf))
	}
	return nil
}

// Query runs a statement that returns rows. T is a row type, a struct whose fields take the columns in order (row types
// and pointers to them included), or a single value.
func Query[T any](s *Session, query string, args ...any) (out []T, err error) {
	if s.alone(query) {
		err = s.Tx(func() error {
			out, err = Query[T](s, query, args...)
			return err
		})
		return out, err
	}
	mark := len(s.changes.rows)
	defer func() { s.undo(mark, err) }()
	rows, err := s.query(query, args)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	buf, ptrs := make([]any, len(names)), make([]any, len(names))
	for i := range buf {
		ptrs[i] = &buf[i]
	}
	out = []T{}
	for rows.Next() {
		var item T
		if err := scan(rows, reflect.ValueOf(&item).Elem(), buf, ptrs); err != nil {
			return nil, wrap(err, query)
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap(err, query)
	}
	return out, nil
}

// QueryOne is the first row of a query, nil when there is none.
func QueryOne[T any](s *Session, query string, args ...any) (*T, error) {
	rows, err := Query[T](s, query, args...)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

// Value is the single value of a query (a count, a sum), the zero value when there is no row or it is NULL.
func Value[T any](s *Session, query string, args ...any) (T, error) {
	row, err := QueryOne[T](s, query, args...)
	if err != nil || row == nil {
		var zero T
		return zero, err
	}
	return *row, nil
}

// List is the rows of a table that fit the rest of the statement: `db.List[db.Task](s, "WHERE status = ? ORDER BY title", "active")`.
func List[T any](s *Session, rest string, args ...any) ([]T, error) {
	t := tableOf[T]()
	return Query[T](s, "SELECT "+t.Cols("")+" FROM "+t.Name+" "+rest, args...)
}

// Find is the first row that fits, nil when there is none.
func Find[T any](s *Session, rest string, args ...any) (*T, error) {
	t := tableOf[T]()
	return QueryOne[T](s, "SELECT "+t.Cols("")+" FROM "+t.Name+" "+rest+" LIMIT 1", args...)
}

// Get is the row with this id, nil when there is none.
func Get[T any](s *Session, id string) (*T, error) { return Find[T](s, "WHERE id = ?", id) }

// Count is the number of rows that fit.
func Count[T any](s *Session, rest string, args ...any) (int64, error) {
	return Value[int64](s, "SELECT count(*) FROM "+tableOf[T]().Name+" "+rest, args...)
}

// Set is column values by column name (as in the table, `created_at`).
type Set map[string]any

// Patch sets a column to a field of a change: a pointer that is nil and a schema.Opt that is absent leave the column alone.
func (set Set) Patch(name string, field any) Set {
	if o, ok := field.(interface{ Given() (any, bool) }); ok {
		if v, given := o.Given(); given {
			set[name] = v
		}
		return set
	}
	if v := reflect.ValueOf(field); v.Kind() == reflect.Pointer && !v.IsNil() {
		set[name] = field
	}
	return set
}

// From sets the columns to the fields of a request, by name (`haAreaId` is ha_area_id): pointers that are nil and
// schema.Opts that are absent are left out, and so are the fields named in skip.
func From(request any, skip ...string) Set {
	set := Set{}
	addFields(set, reflect.ValueOf(request), skip)
	return set
}

func addFields(set Set, v reflect.Value, skip []string) {
	for i := range v.NumField() {
		f := v.Type().Field(i)
		if f.Anonymous {
			addFields(set, v.Field(i), skip)
			continue
		}
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if slices.Contains(skip, name) {
			continue
		}
		field := v.Field(i)
		value := field.Interface()
		if o, ok := value.(interface{ Given() (any, bool) }); ok {
			if inner, given := o.Given(); given {
				set[snake(name)] = inner
			}
			continue
		}
		switch field.Kind() {
		case reflect.Pointer, reflect.Slice, reflect.Map, reflect.Interface:
			if field.IsNil() {
				continue
			}
		}
		set[snake(name)] = value
	}
}

// snake: `ownershipBps` is ownership_bps.
func snake(name string) string {
	var b strings.Builder
	for _, r := range name {
		if r >= 'A' && r <= 'Z' {
			b.WriteByte('_')
			r += 'a' - 'A'
		}
		b.WriteRune(r)
	}
	return b.String()
}

func (set Set) columns(t *Table) ([]string, []any, error) {
	names := make([]string, 0, len(set))
	for name := range set {
		names = append(names, name)
	}
	sort.Strings(names)
	args := make([]any, len(names))
	for i, name := range names {
		c := t.column(name)
		if c == nil {
			return nil, nil, fmt.Errorf("%s has no column %s", t.Name, name)
		}
		if c.JSON {
			args[i] = JSON{set[name]}
		} else {
			args[i] = set[name]
		}
	}
	return names, args, nil
}

// NewID is a random UUID.
func NewID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func (set Set) withDefaults(t *Table) Set {
	out := make(Set, len(set)+3)
	for k, v := range set {
		out[k] = v
	}
	now := dates.Instant(clock.Now())
	for _, c := range t.Columns {
		if _, given := out[c.Name]; given {
			continue
		}
		if c.ID {
			out[c.Name] = NewID()
		} else if c.Name == "created_at" || c.Name == "updated_at" {
			out[c.Name] = now
		}
	}
	return out
}

func insertSQL(t *Table, set Set) (string, []any, error) {
	names, args, err := set.withDefaults(t).columns(t)
	if err != nil {
		return "", nil, err
	}
	return "INSERT INTO " + t.Name + " (" + strings.Join(names, ", ") + ") VALUES (" +
		strings.TrimSuffix(strings.Repeat("?, ", len(names)), ", ") + ")", args, nil
}

// Insert writes a row and returns it. Columns that are not set get the default of the table; id, created_at and
// updated_at are filled in.
func Insert[T any](s *Session, set Set) (T, error) {
	row, err := InsertOr[T](s, set, "")
	if err != nil {
		var zero T
		return zero, err
	}
	return *row, nil
}

// InsertOr is Insert with a conflict clause (`ON CONFLICT DO NOTHING`, `ON CONFLICT(a, b) DO UPDATE SET c =
// excluded.c`); nil when nothing was written.
func InsertOr[T any](s *Session, set Set, onConflict string, args ...any) (*T, error) {
	t := tableOf[T]()
	query, values, err := insertSQL(t, set)
	if err != nil {
		return nil, err
	}
	return QueryOne[T](s, query+" "+onConflict+" RETURNING "+t.Cols(""), append(values, args...)...)
}

// Update changes the rows that fit and returns them. updated_at becomes now unless it is set.
func Update[T any](s *Session, set Set, where string, args ...any) ([]T, error) {
	t := tableOf[T]()
	if _, given := set["updated_at"]; !given && t.column("updated_at") != nil {
		with := make(Set, len(set)+1)
		for k, v := range set {
			with[k] = v
		}
		with["updated_at"] = dates.Instant(clock.Now())
		set = with
	}
	names, values, err := set.columns(t)
	if err != nil {
		return nil, err
	}
	return Query[T](s, "UPDATE "+t.Name+" SET "+strings.Join(names, " = ?, ")+" = ? "+where+" RETURNING "+t.Cols(""),
		append(values, args...)...)
}

// UpdateOne is Update for one row, nil when none fits.
func UpdateOne[T any](s *Session, set Set, where string, args ...any) (*T, error) {
	rows, err := Update[T](s, set, where, args...)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

// Delete removes the rows that fit and returns how many went.
func Delete[T any](s *Session, where string, args ...any) (int64, error) {
	return s.Exec("DELETE FROM "+tableOf[T]().Name+" "+where, args...)
}

// Filter collects conditions that are only known at run time.
type Filter struct {
	parts []string
	Args  []any
}

// Add appends a condition; all of them must hold.
func (f *Filter) Add(condition string, args ...any) {
	f.parts = append(f.parts, "("+condition+")")
	f.Args = append(f.Args, args...)
}

// Where is `WHERE ...`, or nothing without conditions.
func (f *Filter) Where() string {
	if len(f.parts) == 0 {
		return ""
	}
	return "WHERE " + strings.Join(f.parts, " AND ")
}
