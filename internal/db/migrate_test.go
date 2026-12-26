package db

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

const parentAndChild = "CREATE TABLE parent (id text PRIMARY KEY NOT NULL);--> statement-breakpoint\n" +
	"CREATE TABLE owned (id text PRIMARY KEY NOT NULL, parent_id text NOT NULL REFERENCES parent(id) ON DELETE cascade);"

// folder holds migrations given as tag, SQL, tag, SQL.
func folder(t *testing.T, tagsAndSQL ...string) fs.FS {
	t.Helper()
	files := fstest.MapFS{}
	var entries []map[string]any
	for i := 0; i < len(tagsAndSQL); i += 2 {
		files["drizzle/"+tagsAndSQL[i]+".sql"] = &fstest.MapFile{Data: []byte(tagsAndSQL[i+1])}
		entries = append(entries, map[string]any{"tag": tagsAndSQL[i], "when": 1_700_000_000_000 + i})
	}
	journal, err := json.Marshal(map[string]any{"entries": entries})
	if err != nil {
		t.Fatal(err)
	}
	files["drizzle/meta/_journal.json"] = &fstest.MapFile{Data: journal}
	return files
}

func empty(t *testing.T) *DB {
	t.Helper()
	d, err := Open(filepath.Join(t.TempDir(), "x.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	return d
}

func number(t *testing.T, d *DB, query string) (n int) {
	t.Helper()
	if err := d.writes.QueryRow(query).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// The groups before the one that fails stay, none of the failing one does, and foreign keys are on again.
func TestGroupsOfMigrations(t *testing.T) {
	withForeignKeys["0002_on"] = true
	t.Cleanup(func() { delete(withForeignKeys, "0002_on") })
	d := empty(t)
	err := d.Migrate(folder(t, "0000_start", parentAndChild, "0001_off", "ALTER TABLE parent ADD a text;",
		"0002_on", "ALTER TABLE parent ADD b text;",
		"0003_off_again", "ALTER TABLE parent ADD c text;--> statement-breakpoint\nINSERT INTO owned VALUES ('o1', 'nobody');"))
	if _, ok := errors.AsType[*IntegrityError](err); !ok || !strings.Contains(err.Error(), "owned -> parent (1 new)") {
		t.Error(err)
	}
	if n := number(t, d, `SELECT count(*) FROM pragma_table_info('parent')`); n != 3 {
		t.Errorf("%d columns", n)
	}
	if n := number(t, d, `SELECT count(*) FROM __drizzle_migrations`); n != 3 {
		t.Errorf("%d applied", n)
	}
	if number(t, d, `PRAGMA foreign_keys`) != 1 {
		t.Error("foreign keys are off")
	}
}

func TestForeignKeysAreOnAfterAFailure(t *testing.T) {
	d := empty(t)
	err := d.Migrate(folder(t, "0000_broken", "CREATE TABLE a (id text);--> statement-breakpoint\nSELECT * FROM missing;"))
	if err == nil || !strings.Contains(err.Error(), "missing") {
		t.Error(err)
	}
	if number(t, d, `SELECT count(*) FROM sqlite_master WHERE name = 'a'`) != 0 || number(t, d, `PRAGMA foreign_keys`) != 1 {
		t.Error("the failed migration left something")
	}
}

// Inside a transaction the pragma does nothing: better no migration than one that deletes what refers to a rebuilt table.
func TestForeignKeysCannotBeSwitchedInATransaction(t *testing.T) {
	conn, err := empty(t).writes.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	m := &migrator{conn: conn}
	if err := m.exec("BEGIN"); err != nil {
		t.Fatal(err)
	}
	if err := m.setForeignKeys(false); err == nil {
		t.Error("switched")
	}
}

// Two servers that start on the same database at once run a migration once.
func TestMigrationsRunOnce(t *testing.T) {
	t.Setenv(BackupSwitch, "false")
	first := empty(t)
	start := []string{"0000_start", "CREATE TABLE runs (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, note text);"}
	if err := first.Migrate(folder(t, start...)); err != nil {
		t.Fatal(err)
	}
	for i := range 20 {
		start = append(start, fmt.Sprintf("%04d_data", i+1), "INSERT INTO runs (note) VALUES ('once');")
		files := folder(t, start...)
		done := make(chan error)
		for range 3 {
			go func() {
				d, err := Open(first.Path)
				if err == nil {
					err = errors.Join(d.Migrate(files), d.Close())
				}
				done <- err
			}()
		}
		for range 3 {
			if err := <-done; err != nil {
				t.Error(err)
			}
		}
		if n := number(t, first, `SELECT count(*) FROM runs`); n != i+1 {
			t.Fatalf("%d runs instead of %d", n, i+1)
		}
	}
}
