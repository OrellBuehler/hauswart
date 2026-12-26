package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/logs"
)

const (
	ledger = "__drizzle_migrations"
	// BackupSwitch turns the copy before migrating off.
	BackupSwitch = "HAUSWART_MIGRATION_BACKUP"
	copiesKept   = 3
)

// Migration 0026 rebuilds cost_entries and sets aside the rows its DROP TABLE was going to cascade-delete in order to put
// them back; with foreign keys off nothing is deleted and putting them back would be a second copy. Every other
// migration runs with foreign keys off.
var withForeignKeys = map[string]bool{"0026_cost_books_settlements": true}

// IntegrityError is a migration that created rows referring to rows that do not exist.
type IntegrityError struct{ Violations []string }

func (e *IntegrityError) Error() string {
	return "a migration created rows that refer to rows that do not exist (" + strings.Join(e.Violations, ", ") +
		"); its changes were rolled back"
}

type step struct {
	tag         string
	statements  []string
	hash        string
	when        int64
	foreignKeys bool
}

func readSteps(files fs.FS) ([]step, error) {
	raw, err := fs.ReadFile(files, "drizzle/meta/_journal.json")
	if err != nil {
		return nil, err
	}
	var journal struct {
		Entries []struct {
			Tag  string `json:"tag"`
			When int64  `json:"when"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(raw, &journal); err != nil {
		return nil, err
	}
	steps := make([]step, len(journal.Entries))
	for i, e := range journal.Entries {
		text, err := fs.ReadFile(files, "drizzle/"+e.Tag+".sql")
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(text)
		s := step{tag: e.Tag, hash: hex.EncodeToString(sum[:]), when: e.When, foreignKeys: withForeignKeys[e.Tag]}
		for _, statement := range strings.Split(string(text), "--> statement-breakpoint") {
			if strings.TrimSpace(statement) != "" {
				s.statements = append(s.statements, statement)
			}
		}
		steps[i] = s
	}
	return steps, nil
}

type migrator struct {
	conn  *sql.Conn
	steps []step
	file  string
	copy  bool
}

func (m *migrator) exec(query string, args ...any) error {
	_, err := m.conn.ExecContext(context.Background(), query, args...)
	return err
}

func (m *migrator) scan(query string, dst ...any) error {
	return m.conn.QueryRowContext(context.Background(), query).Scan(dst...)
}

func (m *migrator) foreignKeys() (on bool, err error) {
	err = m.scan("PRAGMA foreign_keys", &on)
	return
}

// setForeignKeys reads the pragma back, because it does nothing inside a transaction.
func (m *migrator) setForeignKeys(on bool) error {
	mode := "OFF"
	if on {
		mode = "ON"
	}
	if err := m.exec("PRAGMA foreign_keys = " + mode); err != nil {
		return err
	}
	now, err := m.foreignKeys()
	if err == nil && now != on {
		err = errors.New("foreign keys could not be switched for the migrations")
	}
	return err
}

type dangling struct {
	Table  string `json:"table"`
	Parent string `json:"parent"`
	Count  int    `json:"count"`
}

// danglingReferences counts the rows that point at nothing per pair of tables.
func (m *migrator) danglingReferences() ([]dangling, error) {
	rows, err := m.conn.QueryContext(context.Background(), "PRAGMA foreign_key_check")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var found []dangling
	for rows.Next() {
		var table, parent string
		var id, fk any
		if err := rows.Scan(&table, &id, &parent, &fk); err != nil {
			return nil, err
		}
		i := slices.IndexFunc(found, func(d dangling) bool { return d.Table == table && d.Parent == parent })
		if i < 0 {
			found = append(found, dangling{table, parent, 0})
			i = len(found) - 1
		}
		found[i].Count++
	}
	return found, rows.Err()
}

func created(before, after []dangling) []string {
	var out []string
	for _, a := range after {
		n := a.Count
		for _, b := range before {
			if a.Table == b.Table && a.Parent == b.Parent {
				n -= b.Count
			}
		}
		if n > 0 {
			out = append(out, fmt.Sprintf("%s -> %s (%d new)", a.Table, a.Parent, n))
		}
	}
	return out
}

// pending is everything newer than the newest applied migration.
func (m *migrator) pending() ([]step, error) {
	var last any
	if err := m.scan(`SELECT max(created_at) FROM "`+ledger+`"`, &last); err != nil {
		return nil, err
	}
	var newest int64
	switch v := last.(type) {
	case nil:
		return m.steps, nil
	case int64:
		newest = v
	case float64:
		newest = int64(v)
	case string:
		f, err := strconv.ParseFloat(v, 64)
		if err != nil {
			return nil, errors.New("the ledger of migrations is damaged")
		}
		newest = int64(f)
	}
	var out []step
	for _, s := range m.steps {
		if s.when > newest {
			out = append(out, s)
		}
	}
	return out, nil
}

func (m *migrator) safetyCopy() error {
	var applied int
	if err := m.scan(`SELECT count(*) FROM "`+ledger+`"`, &applied); err != nil || applied == 0 || !m.copy {
		return err
	}
	name, err := m.takeSafetyCopy(time.UnixMilli(clock.Now()).UTC())
	if err != nil {
		return fmt.Errorf("the copy of the database that is written before migrating failed, so nothing was migrated; "+
			"free some disk space, or set %s=false to migrate without it: %w", BackupSwitch, err)
	}
	logs.Info("migrations.safety_copy", "file", name)
	return nil
}

// takeSafetyCopy writes a consistent copy next to the database (through a partial file, so a crash never leaves a broken
// one) and keeps the newest three.
func (m *migrator) takeSafetyCopy(now time.Time) (string, error) {
	dir, base := filepath.Split(m.file)
	at := now.Format("20060102-150405")
	name := base + ".pre-migrate-" + at + ".db"
	for attempt := 2; ; attempt++ {
		if _, err := os.Stat(filepath.Join(dir, name)); errors.Is(err, fs.ErrNotExist) {
			break
		} else if err != nil {
			return "", err
		}
		name = fmt.Sprintf("%s.pre-migrate-%s-%d.db", base, at, attempt)
	}
	partial := filepath.Join(dir, name+".partial")
	if err := remove(partial); err != nil {
		return "", err
	}
	err := m.exec("VACUUM INTO ?", partial)
	if err == nil {
		err = os.Rename(partial, filepath.Join(dir, name))
	}
	if err != nil {
		return "", errors.Join(err, remove(partial))
	}
	return name, dropOldCopies(dir, base)
}

func remove(file string) error {
	if err := os.Remove(file); !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func dropOldCopies(dir, base string) error {
	if dir == "" {
		dir = "."
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	re := regexp.MustCompile(`^` + regexp.QuoteMeta(base) + `\.pre-migrate-(\d{8}-\d{6})(?:-(\d+))?\.db$`)
	type copied struct {
		name, at string
		attempt  int
	}
	var copies []copied
	for _, e := range entries {
		if match := re.FindStringSubmatch(e.Name()); match != nil {
			attempt, _ := strconv.Atoi(match[2])
			copies = append(copies, copied{e.Name(), match[1], max(attempt, 1)})
		}
	}
	sort.Slice(copies, func(i, j int) bool {
		if copies[i].at != copies[j].at {
			return copies[i].at > copies[j].at
		}
		return copies[i].attempt > copies[j].attempt
	})
	for i, c := range copies {
		if i >= copiesKept {
			err = errors.Join(err, os.Remove(filepath.Join(dir, c.name)))
		}
	}
	return err
}

// runGroup runs, in one transaction, the steps at the head of what is pending that share the setting. The pending list is
// worked out only once the write lock is held, so a second instance does not run what the first one just applied.
func (m *migrator) runGroup(foreignKeys bool) (err error) {
	before, err := m.foreignKeys()
	if err != nil {
		return err
	}
	if err := m.setForeignKeys(foreignKeys); err != nil {
		return err
	}
	defer func() { err = errors.Join(err, m.setForeignKeys(before)) }()
	if err := m.exec("BEGIN IMMEDIATE"); err != nil {
		return err
	}
	if err := m.apply(foreignKeys); err != nil {
		return errors.Join(err, m.exec("ROLLBACK"))
	}
	return m.exec("COMMIT")
}

func (m *migrator) apply(foreignKeys bool) error {
	pending, err := m.pending()
	if err != nil {
		return err
	}
	if i := slices.IndexFunc(pending, func(s step) bool { return s.foreignKeys != foreignKeys }); i >= 0 {
		pending = pending[:i]
	}
	if len(pending) == 0 {
		return nil
	}
	var known []dangling
	if !foreignKeys {
		if known, err = m.danglingReferences(); err != nil {
			return err
		}
		if len(known) > 0 {
			logs.Warn("migrations.dangling_references", "references", known)
		}
	}
	for _, s := range pending {
		for _, statement := range s.statements {
			if err := m.exec(statement); err != nil {
				return fmt.Errorf("migration %s: %w", s.tag, err)
			}
		}
		if err := m.exec(`INSERT INTO "`+ledger+`" ("hash", "created_at") VALUES (?, ?)`, s.hash, s.when); err != nil {
			return err
		}
	}
	if !foreignKeys {
		after, err := m.danglingReferences()
		if err != nil {
			return err
		}
		if v := created(known, after); len(v) > 0 {
			return &IntegrityError{v}
		}
	}
	return nil
}

func backupEnabled() (bool, error) {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(BackupSwitch))) {
	case "", "true", "1", "on", "yes":
		return true, nil
	case "false", "0", "off", "no":
		return false, nil
	}
	return false, fmt.Errorf("invalid %s (use true or false)", BackupSwitch)
}

// Migrate applies the migrations of the drizzle folder that are not applied yet, as .claude/rules/migrations.md says:
// foreign keys off and checked before the commit, consecutive migrations with the same setting together or not at all, a
// copy of a database that already has data first.
func (d *DB) Migrate(files fs.FS) error {
	steps, err := readSteps(files)
	if err != nil {
		return err
	}
	conn, err := d.writes.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	m := &migrator{conn: conn, steps: steps, file: d.Path}
	if m.copy, err = backupEnabled(); err != nil {
		return err
	}
	// The same text drizzle's own migrator writes, so a database looks alike whichever migrator created it.
	err = m.exec(`CREATE TABLE IF NOT EXISTS "` + ledger + `" (
				id SERIAL PRIMARY KEY,
				hash text NOT NULL,
				created_at numeric
			)`)
	if err != nil {
		return err
	}
	for copied := false; ; copied = true {
		pending, err := m.pending()
		if err != nil || len(pending) == 0 {
			return err
		}
		if !copied {
			if err := m.safetyCopy(); err != nil {
				return err
			}
		}
		if err := m.runGroup(pending[0].foreignKeys); err != nil {
			return err
		}
	}
}
