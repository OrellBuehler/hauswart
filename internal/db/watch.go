package db

import (
	"cmp"
	"database/sql"
	"errors"
	"strings"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"

	"github.com/orellbuehler/hauswart/internal/logs"
)

// Origin is on whose behalf a session writes.
type Origin struct {
	// UserID is nil when nobody is signed in.
	UserID *string
	// Source is one of contract.ActivitySources.
	Source string
	// TokenName is the name of the API token of the request, nil without one.
	TokenName *string
	// Batch holds together what one request changes, also in several transactions; "" makes every transaction its own.
	Batch string
}

// Values is a row as the database holds it, by column.
type Values map[string]any

// Change is a row that a transaction inserted (Old is nil), changed or deleted (New is nil). SQLite reports every one:
// what a cascade, a trigger or a hand-written statement does too.
type Change struct {
	Table    string
	Old, New Values
}

type watcher struct {
	// columns are those of the watched tables, in the order the file has them (a migration appends, the schema does not).
	columns map[string][]string
	report  func(*Session, []Change) error
}

type changes struct {
	rows []Change
	err  error
}

// Watch calls report with what a transaction changed in these tables, in order, right before it is committed. What report
// writes belongs to the transaction; when it fails, that is logged and undone, and the transaction is committed without it.
func (d *DB) Watch(tables []string, report func(*Session, []Change) error) error {
	w := &watcher{columns: map[string][]string{}, report: report}
	for _, table := range tables {
		names, err := Query[string](d.Session(), "SELECT name FROM pragma_table_info(?) ORDER BY cid", table)
		if err != nil {
			return err
		}
		w.columns[table] = names
	}
	d.watcher = w
	return nil
}

func (s *Session) watch(conn *sql.Conn) (end func(), err error) {
	s.changes = changes{}
	if s.db.watcher == nil {
		return func() {}, nil
	}
	hook := func(f sqlite.PreUpdateHookFn) error {
		return conn.Raw(func(driver any) error {
			driver.(sqlite.HookRegisterer).RegisterPreUpdateHook(f)
			return nil
		})
	}
	return func() { hook(nil) }, hook(s.note)
}

func (s *Session) note(data sqlite.SQLitePreUpdateData) {
	names := s.db.watcher.columns[data.TableName]
	if names == nil || s.changes.err != nil {
		return
	}
	read := func(from func(...any) error) Values {
		cells, out := make([]any, len(names)), make(Values, len(names))
		if err := from(cells...); err != nil {
			s.changes.err = err
		}
		for i, name := range names {
			out[name] = cells[i]
		}
		return out
	}
	change := Change{Table: data.TableName}
	if data.Op != sqlite3.SQLITE_INSERT {
		change.Old = read(data.Old)
	}
	if data.Op != sqlite3.SQLITE_DELETE {
		change.New = read(data.New)
	}
	s.changes.rows = append(s.changes.rows, change)
}

// ReportsMustWork makes a failed report fail its transaction, for tests.
var ReportsMustWork = false

// report hands what the transaction changed to the watcher.
func (s *Session) report() error {
	rows, err := s.changes.rows, s.changes.err
	s.changes = changes{}
	if err == nil && len(rows) > 0 {
		undone := s.Tx(func() error {
			err = s.db.watcher.report(s, rows)
			return err
		})
		err = cmp.Or(err, undone)
	}
	if err != nil {
		logs.Error("db.report_failed", err)
		if ReportsMustWork {
			return err
		}
	}
	return nil
}

// alone says whether a statement writes outside of a transaction although its changes are watched: it needs one then.
func (s *Session) alone(query string) bool {
	if s.conn != nil || s.db.watcher == nil {
		return false
	}
	verb, _, _ := strings.Cut(strings.TrimSpace(query), " ")
	switch strings.ToUpper(verb) {
	case "INSERT", "UPDATE", "DELETE":
		return true
	}
	return false
}

// undo forgets the changes of a statement that failed.
func (s *Session) undo(mark int, err error) {
	if err != nil {
		s.changes.rows = s.changes.rows[:min(mark, len(s.changes.rows))]
	}
}

// Row is a row by its id, nil when there is none.
func (s *Session) Row(table, id string) (Values, error) {
	rows, err := s.query(`SELECT * FROM "`+table+`" WHERE id = ?`, []any{id})
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names, err := rows.Columns()
	if err != nil || !rows.Next() {
		return nil, errors.Join(err, rows.Err())
	}
	cells, ptrs := make([]any, len(names)), make([]any, len(names))
	for i := range cells {
		ptrs[i] = &cells[i]
	}
	if err := rows.Scan(ptrs...); err != nil {
		return nil, err
	}
	out := make(Values, len(names))
	for i, name := range names {
		out[name] = cells[i]
	}
	return out, nil
}
