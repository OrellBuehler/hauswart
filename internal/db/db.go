// Package db holds the SQLite connection, the queries' building blocks and the migrator.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

const (
	readers     = 4
	writeWaitMS = 30_000
)

// DB is one database file: any number of readers and a single writer, whose transactions run one after the other.
type DB struct {
	Path    string
	reads   *sql.DB
	writes  *sql.DB
	watcher *watcher
}

// Open opens (and creates) the database file. It does not migrate it.
func Open(path string) (*DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	dsn := "file:" + (&url.URL{Path: path}).EscapedPath() +
		"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)"
	d := &DB{Path: path}
	var err error
	if d.writes, err = sql.Open("sqlite", dsn); err != nil {
		return nil, err
	}
	d.writes.SetMaxOpenConns(1)
	if err := d.writes.Ping(); err != nil {
		d.writes.Close()
		return nil, err
	}
	if d.reads, err = sql.Open("sqlite", dsn+"&_pragma=query_only(1)"); err != nil {
		return nil, err
	}
	d.reads.SetMaxOpenConns(readers)
	d.reads.SetMaxIdleConns(readers)
	d.reads.SetConnMaxIdleTime(time.Minute)
	return d, nil
}

func (d *DB) Close() error { return errors.Join(d.reads.Close(), d.writes.Close()) }

// Session is the database as one request or job sees it: outside a transaction reads go to a reader and every write is
// its own transaction, inside Tx everything goes to the transaction. A session belongs to one goroutine.
type Session struct {
	// Origin is who the session writes for; nil for what the server does on its own.
	Origin *Origin

	db      *DB
	conn    *sql.Conn
	depth   int
	after   []func()
	changes changes
}

func (d *DB) Session() *Session { return &Session{db: d} }

// Fork is a session on the same database for another goroutine; it is outside any transaction of this one.
func (s *Session) Fork() *Session {
	fork := s.db.Session()
	fork.Origin = s.Origin
	return fork
}

// DB is the database behind the session.
func (s *Session) DB() *DB { return s.db }

// InTx says whether the session is inside a transaction.
func (s *Session) InTx() bool { return s.conn != nil }

// Tx runs fn in one write transaction, taken with BEGIN IMMEDIATE, and commits when fn returns nil. Everything fn does
// through this session is part of it. Inside a transaction it is a savepoint: an error undoes only what fn did.
//
// A service that reads something and writes because of it does both inside one Tx. Never wait for the network in there:
// nobody else can write meanwhile.
func (s *Session) Tx(fn func() error) (err error) {
	ctx := context.Background()
	if s.conn != nil {
		s.depth++
		name := fmt.Sprintf("sp%d", s.depth)
		defer func() { s.depth-- }()
		if _, err := s.conn.ExecContext(ctx, "SAVEPOINT "+name); err != nil {
			return err
		}
		hooks, changed := len(s.after), len(s.changes.rows)
		done := false
		defer func() {
			if !done || err != nil {
				s.after, s.changes.rows = s.after[:hooks], s.changes.rows[:changed]
				_, undo := s.conn.ExecContext(ctx, "ROLLBACK TO "+name)
				_, drop := s.conn.ExecContext(ctx, "RELEASE "+name)
				err = errors.Join(err, undo, drop)
			}
		}()
		if err = fn(); err != nil {
			return err
		}
		done = true
		_, err = s.conn.ExecContext(ctx, "RELEASE "+name)
		return err
	}

	wait, cancel := context.WithTimeout(ctx, writeWaitMS*time.Millisecond)
	conn, err := s.db.writes.Conn(wait)
	cancel()
	if err != nil {
		return fmt.Errorf("waiting for the write lock: %w", err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	s.conn, s.after = conn, nil
	done := false
	unwatch, err := s.watch(conn)
	defer func() {
		unwatch()
		s.conn = nil
		if !done {
			if _, undo := conn.ExecContext(ctx, "ROLLBACK"); undo != nil {
				err = errors.Join(err, undo)
			}
		}
	}()
	if err != nil {
		return err
	}
	if err := fn(); err != nil {
		return err
	}
	if err := s.report(); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return err
	}
	done = true
	s.conn = nil
	after := s.after
	s.after = nil
	for _, f := range after {
		f()
	}
	return nil
}

// AfterCommit runs f once the transaction is committed (at once outside of one), and not at all when it is undone.
func (s *Session) AfterCommit(f func()) {
	if s.conn == nil {
		f()
		return
	}
	s.after = append(s.after, f)
}

func (s *Session) query(query string, args []any) (*sql.Rows, error) {
	query, args, err := bindArgs(query, args)
	if err != nil {
		return nil, err
	}
	var rows *sql.Rows
	switch {
	case s.conn != nil:
		rows, err = s.conn.QueryContext(context.Background(), query, args...)
	case isRead(query):
		rows, err = s.db.reads.QueryContext(context.Background(), query, args...)
	default:
		rows, err = s.db.writes.QueryContext(context.Background(), query, args...)
	}
	if err != nil {
		return nil, wrap(err, query)
	}
	return rows, nil
}

// Exec runs a statement and returns how many rows it changed.
func (s *Session) Exec(query string, args ...any) (n int64, err error) {
	if s.alone(query) {
		err = s.Tx(func() error {
			n, err = s.Exec(query, args...)
			return err
		})
		return n, err
	}
	query, args, err = bindArgs(query, args)
	if err != nil {
		return 0, err
	}
	mark := len(s.changes.rows)
	defer func() { s.undo(mark, err) }()
	var res sql.Result
	if s.conn != nil {
		res, err = s.conn.ExecContext(context.Background(), query, args...)
	} else {
		res, err = s.db.writes.ExecContext(context.Background(), query, args...)
	}
	if err != nil {
		return 0, wrap(err, query)
	}
	return res.RowsAffected()
}

func isRead(query string) bool {
	q := strings.TrimLeft(query, " \t\r\n(")
	if len(q) < 6 {
		return false
	}
	switch strings.ToUpper(q[:6]) {
	case "SELECT", "PRAGMA", "EXPLAI", "VALUES":
		return true
	}
	// WITH ... INSERT does not occur here.
	return strings.EqualFold(q[:4], "WITH")
}

// wrap adds the statement (never its values) to an error of the database.
func wrap(err error, query string) error {
	query = strings.Join(strings.Fields(query), " ")
	if len(query) > 300 {
		query = query[:300] + "..."
	}
	return fmt.Errorf("%w [%s]", err, query)
}

func code(err error) int {
	var e *sqlite.Error
	if errors.As(err, &e) {
		return e.Code()
	}
	return 0
}

// IsUnique says whether a unique index or primary key refused a write.
func IsUnique(err error) bool {
	c := code(err)
	return c == sqlite3.SQLITE_CONSTRAINT_UNIQUE || c == sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY
}

// IsForeignKey says whether a foreign key refused a write.
func IsForeignKey(err error) bool { return code(err) == sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY }

var (
	currentMu sync.RWMutex
	current   *DB
)

// Current is the database of the process.
func Current() *DB {
	currentMu.RLock()
	defer currentMu.RUnlock()
	return current
}

// SetCurrent makes d the database of the process and returns the one before it.
func SetCurrent(d *DB) *DB {
	currentMu.Lock()
	defer currentMu.Unlock()
	before := current
	current = d
	return before
}
