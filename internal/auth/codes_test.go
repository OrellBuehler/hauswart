package auth

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

func TestSignInCodes(t *testing.T) {
	s := golden.NewDB(t).Session()
	const now = 1_800_000_000_000
	browser := func(name string) (user, session string) {
		u, err := db.Insert[row.User](s, db.Set{"username": name, "password_hash": "x"})
		if err != nil {
			t.Fatal(err)
		}
		_, info, err := CreateSession(s, u.ID, now)
		if err != nil {
			t.Fatal(err)
		}
		return u.ID, info.ID
	}
	redeem := func(what, code string, at int64, want string) {
		t.Helper()
		user, err := RedeemSignInCode(s, code, at)
		if err != nil || user == nil && want != "" || user != nil && user.ID != want {
			t.Errorf("%s: %v %v", what, user, err)
		}
	}
	ada, adas := browser("ada")
	ben, bens := browser("ben")

	code, ends := CreateSignInCode(ada, adas, now)
	if len(code) != 22 || int64(ends) != now+contract.SignInCodeLifetimeMs {
		t.Errorf("%q until %d", code, ends)
	}
	redeem("one in time", code, int64(ends)-1, ada)
	redeem("a used one", code, now, "")
	redeem("garbage", "nope", now, "")
	code, ends = CreateSignInCode(ada, adas, now)
	redeem("a late one", code, int64(ends), "")

	first, _ := CreateSignInCode(ada, adas, now)
	other, _ := CreateSignInCode(ben, bens, now)
	second, _ := CreateSignInCode(ada, adas, now)
	redeem("a replaced one", first, now, "")
	redeem("its replacement", second, now, ada)
	redeem("another browser's", other, now, ben)

	code, _ = CreateSignInCode(ada, adas, now)
	DropSignInCodes(ada)
	redeem("a dropped one", code, now, "")
	code, _ = CreateSignInCode(ada, adas, now)
	if err := InvalidateSession(s, adas); err != nil {
		t.Fatal(err)
	}
	redeem("one of a session that ended", code, now, "")
}
