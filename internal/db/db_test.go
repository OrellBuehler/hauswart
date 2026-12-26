package db_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	hauswart "github.com/orellbuehler/hauswart"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

func open(t *testing.T) *db.DB {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "a b.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := d.Migrate(hauswart.Migrations); err != nil {
		t.Fatal(err)
	}
	return d
}

func TestRows(t *testing.T) {
	s := open(t).Session()
	user, err := db.Insert[row.User](s, db.Set{"username": "ada", "password_hash": "x"})
	if err != nil {
		t.Fatal(err)
	}
	if user.Role != "member" || user.OwnershipBps != 5000 || user.ID == "" || user.CreatedAt == 0 || user.DisplayName != nil {
		t.Errorf("defaults: %+v", user)
	}
	if _, err := db.Insert[row.User](s, db.Set{"username": "ada", "password_hash": "x"}); !db.IsUnique(err) {
		t.Errorf("a second ada: %v", err)
	}
	if _, err := db.Insert[row.Session](s, db.Set{"id": "a", "user_id": "nobody", "expires_at": 1}); !db.IsForeignKey(err) {
		t.Errorf("a session of nobody: %v", err)
	}
	if _, err := db.Insert[row.User](s, db.Set{"nme": 1}); err == nil {
		t.Error("an unknown column was taken")
	}

	type joined struct {
		User    row.User
		Session *row.Session
		N       int64
	}
	query := "SELECT " + row.UserTable.Cols("u") + ", " + row.SessionTable.Cols("s") +
		", 7 FROM users u LEFT JOIN sessions s ON s.user_id = u.id WHERE u.username IN (?) AND u.role = ?"
	got, err := db.QueryOne[joined](s, query, db.In([]string{"ada", "bob"}), "member")
	if err != nil || got == nil || got.Session != nil || got.User.ID != user.ID || got.N != 7 {
		t.Fatalf("%+v %v", got, err)
	}
	none, err := db.Query[joined](s, query, db.In([]string{}), "member")
	if err != nil || len(none) != 0 {
		t.Fatalf("%+v %v", none, err)
	}
	if n, err := db.Count[row.User](s, "WHERE id NOT IN (?)", db.In([]string{})); err != nil || n != 1 {
		t.Fatalf("%d %v", n, err)
	}
	changed, err := db.UpdateOne[row.User](s, db.Set{"display_name": "Ada"}, "WHERE id = ?", user.ID)
	if err != nil || changed == nil || *changed.DisplayName != "Ada" {
		t.Fatalf("%+v %v", changed, err)
	}
	token, err := db.Insert[row.APIToken](s, db.Set{"user_id": user.ID, "kind": "mcp", "name": "a", "token_hash": "h",
		"prefix": "p", "scopes": []string{"read"}})
	if err != nil || len(token.Scopes) != 1 || token.Scopes[0] != "read" {
		t.Fatalf("%+v %v", token, err)
	}
}

func TestTx(t *testing.T) {
	s := open(t).Session()
	add := func(name string) error {
		_, err := db.Insert[row.Room](s, db.Set{"name": name, "slug": name})
		return err
	}
	count := func(want int64) {
		t.Helper()
		if n, err := db.Count[row.Room](s, ""); err != nil || n != want {
			t.Fatalf("%d rooms, not %d (%v)", n, want, err)
		}
	}
	oops := errors.New("oops")
	ran := 0
	err := s.Tx(func() error {
		if err := add("a"); err != nil {
			return err
		}
		if err := s.Tx(func() error {
			s.AfterCommit(func() { ran += 100 })
			return errors.Join(add("b"), oops)
		}); !errors.Is(err, oops) {
			t.Fatal(err)
		}
		s.AfterCommit(func() { ran++ })
		count(1)
		if n, _ := db.Count[row.Room](s.Fork(), ""); n != 0 {
			t.Error("another session sees what is not committed")
		}
		return nil
	})
	if err != nil || ran != 1 {
		t.Fatal(err, ran)
	}
	count(1)
	if err := s.Tx(func() error { return errors.Join(add("c"), oops) }); !errors.Is(err, oops) {
		t.Fatal(err)
	}
	count(1)
	func() {
		defer func() { recover() }()
		s.Tx(func() error { add("d"); panic("x") })
	}()
	count(1)
	if err := add("e"); err != nil {
		t.Fatal(err)
	}
	count(2)
}

func TestSafetyCopies(t *testing.T) {
	d := open(t)
	if err := d.Migrate(hauswart.Migrations); err != nil {
		t.Fatal(err)
	}
	for range 5 {
		if _, err := d.Session().Exec(`DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)`); err != nil {
			t.Fatal(err)
		}
		// The newest migration is applied already, so running it again fails; the copy is made before.
		d.Migrate(hauswart.Migrations)
	}
	entries, _ := os.ReadDir(filepath.Dir(d.Path))
	copies := 0
	for _, e := range entries {
		if strings.Contains(e.Name(), ".pre-migrate-") {
			copies++
		}
	}
	if copies != 3 {
		t.Errorf("%d copies", copies)
	}
}
