package db

import (
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestWatch(t *testing.T) {
	d, err := Open(filepath.Join(t.TempDir(), "watch.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	s := d.Session()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE TABLE parents (id TEXT PRIMARY KEY, name TEXT)")
	exec("CREATE TABLE children (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parents(id) ON DELETE CASCADE, n INTEGER UNIQUE)")
	exec("CREATE TABLE other (id TEXT)")
	exec("CREATE TABLE log (id INTEGER PRIMARY KEY, text TEXT)")
	// The column in front of the table is behind it for a row from before it.
	exec("INSERT INTO parents VALUES ('old', 'Old')")
	exec("ALTER TABLE parents ADD COLUMN size INTEGER DEFAULT 7")

	var seen []string
	var fails error
	err = d.Watch([]string{"parents", "children"}, func(s *Session, changes []Change) error {
		if _, err := s.Exec("INSERT INTO log (text) VALUES ('told')"); err != nil {
			return err
		}
		for _, c := range changes {
			seen = append(seen, fmt.Sprintf("%s %v>%v", c.Table, c.Old, c.New))
		}
		return fails
	})
	if err != nil {
		t.Fatal(err)
	}
	wants := func(want ...string) {
		t.Helper()
		if !slices.Equal(seen, want) {
			t.Errorf("seen\n  %s\nand not\n  %s", strings.Join(seen, "\n  "), strings.Join(want, "\n  "))
		}
		seen = nil
	}

	exec("INSERT INTO other VALUES ('x')")
	wants()
	exec("UPDATE parents SET name = 'New' WHERE id = 'old'")
	wants("parents map[id:old name:Old size:7]>map[id:old name:New size:7]")
	if got, err := Query[string](s, "INSERT INTO children VALUES ('a', 'old', 1), ('b', NULL, 2) RETURNING id"); err != nil || len(got) != 2 {
		t.Fatal(got, err)
	}
	wants("children map[]>map[id:a n:1 parent_id:old]", "children map[]>map[id:b n:2 parent_id:<nil>]")
	exec("DELETE FROM parents")
	wants("parents map[id:old name:New size:7]>map[]", "children map[id:a n:1 parent_id:old]>map[]")

	// Undone: a statement that fails half way, a savepoint, a transaction.
	boom := errors.New("boom")
	if err := s.Tx(func() error {
		exec("INSERT INTO children VALUES ('c', NULL, 3)")
		if _, err := s.Exec("INSERT INTO children VALUES ('d', NULL, 4), ('e', NULL, 3)"); err == nil {
			t.Error("the same number twice")
		}
		if err := s.Tx(func() error {
			exec("DELETE FROM children")
			return boom
		}); !errors.Is(err, boom) {
			t.Error(err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	wants("children map[]>map[id:c n:3 parent_id:<nil>]")
	if err := s.Tx(func() error {
		exec("DELETE FROM children")
		return boom
	}); !errors.Is(err, boom) {
		t.Fatal(err)
	}
	wants()

	// A log that cannot be written does not keep anybody from working.
	told, _ := Value[int](s, "SELECT count(*) FROM log")
	fails = boom
	exec("DELETE FROM children WHERE id = 'c'")
	if n, _ := Value[int](s, "SELECT count(*) FROM children"); n != 1 {
		t.Errorf("%d children", n)
	}
	if n, _ := Value[int](s, "SELECT count(*) FROM log"); n != told {
		t.Error("the failed report left something")
	}
}
