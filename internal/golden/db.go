package golden

import (
	"bytes"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	hauswart "github.com/orellbuehler/hauswart"
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
)

type tables map[string][]map[string]any

// NewDB is an empty database with every migration applied.
func NewDB(t testing.TB) *db.DB {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := d.Migrate(hauswart.Migrations); err != nil {
		t.Fatal(err)
	}
	return d
}

// errUndo ends the transaction of a call, so that the next one starts with an empty database.
var errUndo = errors.New("undo")

// ReplayDB is Replay for services: each call starts with the rows the database had and must leave those it left. The
// functions take the context first, and may be adapters around the real ones, as long as they pass on what they get.
//
// Go makes other ids, slugs and tokens than were recorded: a value that is new on both sides, and looks made up, stands
// for the recorded one wherever it appears. created_at and updated_at only have to change where they did. What runs
// after the transaction (Session.AfterCommit) does not run here.
func ReplayDB(t *testing.T, file string, funcs map[string]any, skip ...string) {
	t.Helper()
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	const workers = 4
	sessions := make(chan *db.Session, workers)
	for range workers {
		sessions <- NewDB(t).Session()
	}
	replay(t, file, funcs, skip, workers, func(c call, fn any) string {
		s := <-sessions
		defer func() { sessions <- s }()
		return c.checkDB(s, fn)
	})
}

func (c call) checkDB(s *db.Session, fn any) (problem string) {
	err := s.Tx(func() error {
		if problem = c.restore(s); problem != "" {
			return errUndo
		}
		before, err := readTables(s)
		if err != nil {
			return err
		}
		var out any
		// Its own savepoint: what a service leaves behind when it fails is not kept in Go.
		var failed error
		func() {
			defer func() {
				if r := recover(); r != nil {
					problem = fmt.Sprintf("  panic: %v", r)
				}
			}()
			failed = s.Tx(func() error {
				var err error
				out, err, problem = c.run(fn, app.New(s, c.Now))
				return err
			})
		}()
		if problem != "" {
			return errUndo
		}
		if problem = c.compareError(failed); problem != "" || failed != nil {
			return errUndo
		}
		after, err := readTables(s)
		if err != nil {
			return err
		}
		problem = c.compareState(before, after, out)
		return errUndo
	})
	if err != nil && !errors.Is(err, errUndo) {
		return "  " + err.Error()
	}
	return problem
}

func (c call) restore(s *db.Session) string {
	if _, err := s.Exec("PRAGMA defer_foreign_keys = ON"); err != nil {
		return "  " + err.Error()
	}
	// What the migrations put in.
	made, err := readTables(s)
	if err != nil {
		return "  " + err.Error()
	}
	for table := range made {
		if _, err := s.Exec(`DELETE FROM "` + table + `"`); err != nil {
			return "  " + err.Error()
		}
	}
	for table, rows := range c.Before {
		for _, r := range rows {
			names := slices.Sorted(maps.Keys(r))
			args := make([]any, len(names))
			for i, name := range names {
				args[i] = r[name]
				if n, ok := r[name].(float64); ok && n == float64(int64(n)) {
					args[i] = int64(n)
				}
			}
			_, err := s.Exec(`INSERT INTO "`+table+`" ("`+strings.Join(names, `", "`)+`") VALUES (`+
				strings.TrimSuffix(strings.Repeat("?, ", len(names)), ", ")+")", args...)
			if err != nil {
				return "  restoring " + table + ": " + err.Error()
			}
		}
	}
	if _, err := s.Exec("PRAGMA defer_foreign_keys = OFF"); err != nil {
		return "  " + err.Error()
	}
	return ""
}

var tablesOnce struct {
	sync.Mutex
	columns map[string][]string
}

// columnsOf are the tables with their columns, as the recorder writes them down.
func columnsOf(s *db.Session) (map[string][]string, error) {
	tablesOnce.Lock()
	defer tablesOnce.Unlock()
	if tablesOnce.columns != nil {
		return tablesOnce.columns, nil
	}
	type column struct{ Table, Name string }
	all, err := db.Query[column](s, `SELECT m.name, c.name FROM sqlite_schema m, pragma_table_info(m.name) c
		WHERE m.type = 'table' AND m.name NOT GLOB 'sqlite_*' AND m.name NOT GLOB '__*' AND m.name NOT LIKE '%_fts%' AND m.name <> 'search_vocab'`)
	if err != nil {
		return nil, err
	}
	tablesOnce.columns = map[string][]string{}
	for _, c := range all {
		tablesOnce.columns[c.Table] = append(tablesOnce.columns[c.Table], c.Name)
	}
	return tablesOnce.columns, nil
}

func readTables(s *db.Session) (tables, error) {
	columns, err := columnsOf(s)
	if err != nil {
		return nil, err
	}
	out := tables{}
	for table, names := range columns {
		pairs := make([]string, len(names))
		for i, name := range names {
			pairs[i] = "'" + name + `', "` + name + `"`
		}
		rows, err := db.Query[string](s, "SELECT json_object("+strings.Join(pairs, ", ")+`) FROM "`+table+`" ORDER BY rowid`)
		if err != nil {
			return nil, err
		}
		for _, text := range rows {
			r := map[string]any{}
			if err := json.Unmarshal([]byte(text), &r); err != nil {
				return nil, err
			}
			maps.DeleteFunc(r, func(_ string, v any) bool { return v == nil })
			out[table] = append(out[table], r)
		}
	}
	return out, nil
}

func (c call) compareError(err error) string {
	if (err != nil) != (c.Throws != nil) {
		return fmt.Sprintf("  error %v, wanted %v", err, c.Throws)
	}
	code, isAPI := c.Throws["code"].(string)
	if err == nil || !isAPI {
		return ""
	}
	known := app.AsError(err)
	if known == nil {
		return fmt.Sprintf("  error %v, wanted %v", err, c.Throws)
	}
	details, _ := json.Marshal(known.Details, json.Deterministic(true))
	want, _ := json.Marshal(c.Throws["details"], json.Deterministic(true))
	if known.Code != code || known.Message != c.Throws["message"] || !equal(decode(details), decode(want)) {
		return fmt.Sprintf("  error %v %s, wanted %v", err, details, c.Throws)
	}
	return ""
}

func decode(b []byte) (v any) {
	if json.Unmarshal(b, &v) != nil {
		return string(b)
	}
	return v
}

// Encrypted secrets and password hashes have their own shapes.
var madeUp = regexp.MustCompile(`^([A-Za-z0-9_+/=-]{8,}|v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\$argon2id\$[A-Za-z0-9$=,+/]+)$`)

// compareState pairs the rows that are new on both sides to learn which made-up value stands for which.
func (c call) compareState(before, after tables, out any) string {
	want := tables{}
	maps.Copy(want, before)
	maps.Copy(want, c.After)
	known, err := json.Marshal([]any{before, c.Args})
	if err != nil {
		return "  " + err.Error()
	}
	stands := map[string]string{}
	pair := func(have, recorded any) {
		a, ok1 := have.(string)
		b, ok2 := recorded.(string)
		if ok1 && ok2 && a != b && madeUp.MatchString(a) && madeUp.MatchString(b) &&
			!bytes.Contains(known, []byte(a)) && !bytes.Contains(known, []byte(b)) {
			stands[a] = b
		}
	}
	var problems []string
	for _, table := range slices.Sorted(maps.Keys(want)) {
		have := after[table]
		if len(have) != len(want[table]) {
			problems = append(problems, fmt.Sprintf("  %s has %d rows, wanted %d", table, len(have), len(want[table])))
			continue
		}
		for i, r := range have {
			for name, v := range r {
				pair(v, want[table][i][name])
			}
		}
	}
	for table, rows := range after {
		if _, there := want[table]; !there {
			problems = append(problems, fmt.Sprintf("  %s has %d rows, wanted none", table, len(rows)))
		}
	}
	if len(problems) > 0 {
		return strings.Join(problems, "\n")
	}
	text, err := json.Marshal(out, json.Deterministic(true))
	if err != nil {
		return "  " + err.Error()
	}
	var recorded any
	if err := json.Unmarshal(c.Out, &recorded); err != nil {
		return "  " + err.Error()
	}
	have := decode(text)
	pairAll(have, recorded, pair)
	rename := func(v any) any { return renamed(v, stands) }
	for _, table := range slices.Sorted(maps.Keys(want)) {
		old := byKey(before[table])
		for i, r := range after[table] {
			w := want[table][i]
			for _, name := range slices.Sorted(maps.Keys(union(r, w))) {
				a, b := rename(r[name]), w[name]
				if name == "created_at" || name == "updated_at" {
					// Only: what TypeScript touched, Go touches.
					if was, there := old[fmt.Sprint(r["id"])]; there && reflect.DeepEqual(was[name], a) && !reflect.DeepEqual(was[name], b) {
						problems = append(problems, fmt.Sprintf("  %s[%d].%s did not change", table, i, name))
					}
					continue
				}
				if !equal(fromText(a), fromText(b)) {
					problems = append(problems, fmt.Sprintf("  %s[%d].%s is %v, wanted %v", table, i, name, a, b))
				}
			}
		}
	}
	if have = rename(have); !matches(have, recorded) {
		got, _ := json.Marshal(have, json.Deterministic(true))
		problems = append(problems, "  got  "+short(got)+"\n  want "+short(c.Out))
	}
	return strings.Join(problems, "\n")
}

func byKey(rows []map[string]any) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, r := range rows {
		out[fmt.Sprint(r["id"])] = r
	}
	return out
}

func union(a, b map[string]any) map[string]any {
	out := maps.Clone(a)
	maps.Copy(out, b)
	return out
}

// fromText reads a column that holds JSON.
func fromText(v any) any {
	if s, ok := v.(string); ok && (strings.HasPrefix(s, "{") || strings.HasPrefix(s, "[")) {
		return decode([]byte(s))
	}
	return v
}

func renamed(v any, stands map[string]string) any {
	switch v := v.(type) {
	case string:
		if to, ok := stands[v]; ok {
			return to
		}
		for from, to := range stands {
			v = strings.ReplaceAll(v, from, to)
		}
		return v
	case []any:
		for i := range v {
			v[i] = renamed(v[i], stands)
		}
	case map[string]any:
		for k := range v {
			v[k] = renamed(v[k], stands)
		}
	}
	return v
}

// lower finds the fields of an object without looking at the case: a row of Go says HAAreaID, one of TypeScript haAreaId.
func lower(m map[string]any) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[strings.ToLower(k)] = v
	}
	return out
}

// typed turns what the recorder marked into what Go's answer looks like.
func typed(v any) any {
	if m, ok := v.(map[string]any); ok && len(m) == 1 {
		if ms, ok := m["$date"].(float64); ok {
			return dates.ISO(int64(ms))
		}
		if set, ok := m["$set"]; ok {
			return set
		}
		if entries, ok := m["$map"].([]any); ok {
			out := map[string]any{}
			for _, e := range entries {
				pair := e.([]any)
				out[fmt.Sprint(pair[0])] = pair[1]
			}
			return out
		}
	}
	return v
}

func pairAll(have, recorded any, pair func(a, b any)) {
	recorded = typed(recorded)
	switch h := have.(type) {
	case string:
		pair(h, recorded)
	case []any:
		if r, ok := recorded.([]any); ok && len(r) == len(h) {
			for i := range h {
				pairAll(h[i], r[i], pair)
			}
		}
	case map[string]any:
		if r, ok := recorded.(map[string]any); ok {
			r := lower(r)
			for k, v := range lower(h) {
				pairAll(v, r[k], pair)
			}
		}
	}
}

// matches compares an answer. A field only one side has is not compared: a service of Go answers what the API shows,
// one of TypeScript the row.
func matches(have, recorded any) bool {
	recorded = typed(recorded)
	switch h := have.(type) {
	case []any:
		r, ok := recorded.([]any)
		if !ok || len(r) != len(h) {
			return false
		}
		for i := range h {
			if !matches(h[i], r[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		r, ok := recorded.(map[string]any)
		if !ok {
			return false
		}
		r = lower(r)
		for k, v := range lower(h) {
			if k == "createdat" || k == "updatedat" {
				continue
			}
			if w, there := r[k]; there && !matches(v, w) {
				return false
			}
		}
		return true
	}
	return equal(have, recorded)
}
