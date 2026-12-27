package api

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

func TestPruneKeys(t *testing.T) {
	s := golden.NewDB(t).Session()
	const now = 200 * dates.DayMS
	user, err := db.Insert[row.User](s, db.Set{"username": "anna", "password_hash": "x"})
	if err != nil {
		t.Fatal(err)
	}
	for key, age := range map[string]int64{"old": 90*dates.DayMS + 1, "kept": 90 * dates.DayMS} {
		if _, err := db.Insert[row.IdempotencyKey](s, db.Set{"user_id": user.ID, "key": key, "operation": "x",
			"request_digest": "x", "created_at": now - age}); err != nil {
			t.Fatal(err)
		}
	}
	if n, err := PruneKeys(s, now); n != 1 || err != nil {
		t.Errorf("%d deleted, %v", n, err)
	}
	if left, err := db.Value[string](s, "SELECT key FROM idempotency_keys"); left != "kept" || err != nil {
		t.Errorf("%q, %v", left, err)
	}
}
