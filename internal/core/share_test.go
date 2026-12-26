package core

import (
	"bytes"
	"compress/gzip"
	"encoding/json/jsontext"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

type recordedLink struct {
	ID             string         `json:"id"`
	CreatedBy      *string        `json:"createdBy"`
	Label          string         `json:"label"`
	TokenHash      string         `json:"tokenHash"`
	StartsAt       *recordedDate  `json:"startsAt"`
	ExpiresAt      recordedDate   `json:"expiresAt"`
	RevokedAt      *recordedDate  `json:"revokedAt"`
	PINHash        *string        `json:"pinHash"`
	PINFailures    int64          `json:"pinFailures"`
	IncludeSecrets bool           `json:"includeSecrets"`
	SectionsJSON   jsontext.Value `json:"sectionsJson"`
	Locale         string         `json:"locale"`
	LastViewedAt   *recordedDate  `json:"lastViewedAt"`
	ViewCount      int64          `json:"viewCount"`
	CreatedAt      recordedDate   `json:"createdAt"`
	UpdatedAt      recordedDate   `json:"updatedAt"`
}

func (l recordedLink) row() row.GuestLink {
	return row.GuestLink{
		ID: l.ID, CreatedBy: l.CreatedBy, Label: l.Label, TokenHash: l.TokenHash, StartsAt: l.StartsAt.instant(),
		ExpiresAt: *l.ExpiresAt.instant(), RevokedAt: l.RevokedAt.instant(), PINHash: l.PINHash, PINFailures: l.PINFailures,
		IncludeSecrets: l.IncludeSecrets, Sections: l.SectionsJSON, Locale: l.Locale, LastViewedAt: l.LastViewedAt.instant(),
		ViewCount: l.ViewCount, CreatedAt: *l.CreatedAt.instant(), UpdatedAt: *l.UpdatedAt.instant(),
	}
}

func createdAsRecorded(out contract.CreatedGuestLink, err error) (map[string]any, error) {
	return map[string]any{"record": out.GuestLink, "token": strings.TrimPrefix(out.URL, "/g/")}, err
}

// limitless writes the recording without the guesses that a rate limit answered: the limiter's memory is not recorded.
func limitless(t *testing.T, file string) string {
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	all, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	zw := gzip.NewWriter(&out)
	for line := range bytes.Lines(all) {
		if bytes.Contains(line, []byte(`"result":"limited"`)) {
			continue
		}
		if _, err := zw.Write(line); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "calls.json.gz")
	if err := os.WriteFile(path, out.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestShareAgainstTypeScript(t *testing.T) {
	// The recorded cookies were signed with the development key.
	t.Setenv("NODE_ENV", "test")
	golden.ReplayDB(t, limitless(t, "testdata/share.json.gz"), map[string]any{
		"sectionsOf": func(_ *app.Ctx, l recordedLink) (guestSelection, error) { return selectionOf(l.row()) },
		"linkStatus": func(_ *app.Ctx, l recordedLink, now int64) string { return guestLinkStatus(l.row(), now) },
		"listGuestLinks": func(c *app.Ctx) ([]contract.GuestLink, error) {
			out, err := ListGuestLinks(c)
			return out.Items, err
		},
		"getGuestLink": getGuestLink,
		"createGuestLink": func(c *app.Ctx, userID, locale string, in contract.CreateGuestLinkRequest) (map[string]any, error) {
			c.User = &app.User{ID: userID, Locale: locale}
			return createdAsRecorded(CreateGuestLink(c, in, ""))
		},
		"updateGuestLink": UpdateGuestLink,
		"rotateGuestLink": func(c *app.Ctx, id string) (map[string]any, error) {
			return createdAsRecorded(RotateGuestLink(c, id, ""))
		},
		"revokeGuestLink":      RevokeGuestLink,
		"findGuestLinkByToken": findGuestLink,
		"recordGuestView":      func(c *app.Ctx, l recordedLink) error { return RecordGuestView(c, l.row()) },
		"addPinFailure":        addPINFailure,
		"clearPinFailures":     func(c *app.Ctx, l recordedLink) error { return clearPINFailures(c, l.row()) },
		"pinCookie": func(c *app.Ctx, l recordedLink, now int64) (map[string]any, error) {
			c.Now = now
			value, expires, err := guestPINCookie(c, l.row())
			return map[string]any{"value": value, "expires": dates.Instant(expires)}, err
		},
		"hasPinAccess": func(c *app.Ctx, l recordedLink, cookie string, now int64) bool {
			c.Now = now
			return hasPINAccess(c, l.row(), cookie)
		},
		"resolveGuestAccess": func(c *app.Ctx, token, cookie string) (map[string]any, error) {
			link, state, err := GuestAccess(c, token, cookie)
			out := map[string]any{"state": []string{"unknown", "gone", "locked", "ok"}[state]}
			if link != nil {
				out["link"] = link
			}
			return out, err
		},
		"attemptPin": func(c *app.Ctx, l recordedLink, pin, address string) (map[string]any, error) {
			auth.GuestPINLimiter.Reset()
			unlock, err := AttemptGuestPIN(c, l.row(), pin, address)
			if err != nil || unlock == nil {
				return map[string]any{"result": "wrong"}, err
			}
			cookie := map[string]any{"value": unlock.Value, "expires": dates.Instant(unlock.Expires)}
			return map[string]any{"result": "ok", "cookie": cookie}, nil
		},
		"pageAccessible": func(_ *app.Ctx, l recordedLink, p struct {
			ID           string        `json:"id"`
			Section      string        `json:"section"`
			GuestVisible bool          `json:"guestVisible"`
			ArchivedAt   *recordedDate `json:"archivedAt"`
		}) (bool, error) {
			selection, err := selectionOf(l.row())
			return pageAccessible(selection, row.DocPage{
				ID: p.ID, Section: p.Section, GuestVisible: p.GuestVisible, ArchivedAt: p.ArchivedAt.instant(),
			}), err
		},
		"getGuestHome": func(c *app.Ctx, l recordedLink, token string) (GuestHome, error) {
			return GetGuestHome(c, l.row(), token)
		},
		"getGuestPage": func(c *app.Ctx, l recordedLink, token, slug string) (*GuestPage, error) {
			return GetGuestPage(c, l.row(), token, slug)
		},
		"getGuestFile": func(c *app.Ctx, l recordedLink, id string) (*row.Attachment, error) {
			return GetGuestFile(c, l.row(), id)
		},
	}, "clearGuestRenderCache", "isPinLocked",
		// Takes no context, so the rows were not recorded.
		"purgeDeadShareLinks")
}

func TestPurgeDeadShareLinks(t *testing.T) {
	s := golden.NewDB(t).Session()
	const now = int64(100 * 24 * 60 * 60 * 1000)
	old, recent := now-deadLinkRetentionMS-1, now-deadLinkRetentionMS+1
	for _, link := range []struct {
		id      string
		expires int64
		revoked any
	}{{"revoked", now, old}, {"expired", old, nil}, {"revoked-lately", now, recent}, {"expired-lately", recent, nil}} {
		if _, err := s.Exec(`INSERT INTO guest_links (id, label, token_hash, expires_at, revoked_at, sections_json,
			created_at, updated_at) VALUES (?, 'x', ?, ?, ?, '{"sections":[],"pageIds":[]}', 0, 0)`,
			link.id, link.id, link.expires, link.revoked); err != nil {
			t.Fatal(err)
		}
	}
	links, feeds, err := PurgeDeadShareLinks(app.New(s, now))
	if err != nil || links != 2 || feeds != 0 {
		t.Fatalf("purged %d links and %d feeds, %v", links, feeds, err)
	}
	left, err := db.Query[string](s, "SELECT id FROM guest_links ORDER BY id")
	if err != nil || !slices.Equal(left, []string{"expired-lately", "revoked-lately"}) {
		t.Fatalf("left %v, %v", left, err)
	}
}
