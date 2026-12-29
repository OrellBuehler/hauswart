package auth

import (
	"regexp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const (
	tokenPrefix     = "hw_"
	shownPrefix     = 8
	lastUsedEveryMS = 60_000
	// MobileTokenLifetimeMS: a mobile token ends this long after it was last used, written at most once a day.
	MobileTokenLifetimeMS = 90 * dayMS
	mobileRenewAfterMS    = dayMS
)

var tokenRE = regexp.MustCompile(`^hw_[A-Za-z0-9_-]{43}$`)

// KnownScopes drops the scopes this server does not know.
func KnownScopes(scopes []string) []string {
	return slices.DeleteFunc(slices.Clone(scopes), func(s string) bool { return !slices.Contains(contract.Scopes, s) })
}

// CreateToken returns the plaintext once; only its hash is stored.
func CreateToken(s *db.Session, userID, kind, name string, scopes []string, expiresAt *dates.Instant) (string, row.APIToken, error) {
	token := tokenPrefix + secrets.Token()
	record, err := db.Insert[row.APIToken](s, db.Set{
		"user_id": userID, "kind": kind, "name": name, "token_hash": secrets.Hash(token), "prefix": token[:shownPrefix],
		"scopes": scopes, "expires_at": expiresAt,
	})
	return token, record, err
}

// VerifyToken is the caller behind a bearer token, nil when it is unknown, revoked or over. last_used_at is written at
// most once a minute, and a mobile token in use gets its full lifetime again at most once a day.
func VerifyToken(s *db.Session, plaintext string, now int64) (*app.Principal, error) {
	if !tokenRE.MatchString(plaintext) {
		return nil, nil
	}
	found, err := db.QueryOne[struct {
		Token row.APIToken
		User  row.User
	}](s, "SELECT "+row.APITokenTable.Cols("t")+", "+row.UserTable.Cols("u")+
		" FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?", secrets.Hash(plaintext))
	if err != nil || found == nil {
		return nil, err
	}
	token := found.Token
	if token.RevokedAt != nil || token.ExpiresAt != nil && int64(*token.ExpiresAt) <= now {
		return nil, nil
	}
	set := db.Set{}
	if token.Kind == contract.TokenKindMobile && token.ExpiresAt != nil &&
		int64(*token.ExpiresAt)-now < MobileTokenLifetimeMS-mobileRenewAfterMS {
		token.ExpiresAt = dates.At(now + MobileTokenLifetimeMS)
		set["expires_at"] = token.ExpiresAt
	}
	if token.LastUsedAt == nil || int64(*token.LastUsedAt) <= now-lastUsedEveryMS {
		set["last_used_at"] = dates.Instant(now)
	}
	if len(set) > 0 {
		if _, err := db.Update[row.APIToken](s, set, "WHERE id = ?", token.ID); err != nil {
			return nil, err
		}
	}
	user, scopes := Caller(found.User), KnownScopes(token.Scopes)
	return &app.Principal{
		User:   user,
		Token:  &app.TokenInfo{ID: token.ID, Kind: token.Kind, Name: token.Name, Scopes: scopes, ExpiresAt: token.ExpiresAt},
		Scopes: app.EffectiveScopes(user.Role, scopes, false),
	}, nil
}

// ListTokens is the user's own tokens that are not revoked, newest first.
func ListTokens(s *db.Session, userID string) ([]row.APIToken, error) {
	return db.List[row.APIToken](s, "WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC, id DESC", userID)
}

// RevokeToken is false when the token does not exist, is not theirs or is revoked already.
func RevokeToken(s *db.Session, userID, id string, now int64) (bool, error) {
	gone, err := db.Update[row.APIToken](s, db.Set{"revoked_at": dates.Instant(now)},
		"WHERE id = ? AND user_id = ? AND revoked_at IS NULL", id, userID)
	if err != nil {
		return false, err
	}
	return len(gone) > 0, forgetSignedOutApps(s)
}

// RevokeUserTokens revokes a user's live tokens, of one kind or ("") all, and returns how many.
func RevokeUserTokens(s *db.Session, userID, kind string, now int64) (int64, error) {
	var f db.Filter
	f.Add("user_id = ?", userID)
	f.Add("revoked_at IS NULL")
	if kind != "" {
		f.Add("kind = ?", kind)
	}
	gone, err := db.Update[row.APIToken](s, db.Set{"revoked_at": dates.Instant(now)}, f.Where(), f.Args...)
	if err != nil {
		return 0, err
	}
	return int64(len(gone)), forgetSignedOutApps(s)
}

// forgetSignedOutApps deletes the phones (internal/push) whose app was signed out, along with Apple's address for them.
// Call it after revoking tokens.
func forgetSignedOutApps(s *db.Session) error {
	_, err := db.Delete[row.PushAppDevice](s, "WHERE token_id IN (SELECT id FROM api_tokens WHERE revoked_at IS NOT NULL)")
	return err
}

const (
	expiredSessionRetentionMS = 7 * dayMS
	inactiveTokenRetentionMS  = 30 * dayMS
)

// PurgeCredentials deletes sessions that ended over 7 days ago or outlived the longest lifetime, and tokens that were
// revoked or ended over 30 days ago.
func PurgeCredentials(s *db.Session, now int64) (sessions, tokens int64, err error) {
	sessions, err = db.Delete[row.Session](s, "WHERE (expires_at < ? OR created_at < ?) AND "+receivesNoPush,
		now-expiredSessionRetentionMS, now-SessionMaxLifetimeMS)
	if err != nil {
		return
	}
	tokens, err = db.Delete[row.APIToken](s, "WHERE revoked_at < ?1 OR expires_at < ?1", now-inactiveTokenRetentionMS)
	return
}
