package core

import (
	"context"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/row"
)

func TestConnectionsAgainstTypeScript(t *testing.T) {
	t.Setenv("NODE_ENV", "test")
	// As in the tests that recorded the calls: names are not resolved.
	netguard.SetTestPolicy(true, nil)
	t.Cleanup(func() { netguard.SetTestPolicy(false, nil) })
	golden.ReplayDB(t, "testdata/connections.json.gz", map[string]any{
		"ownerFor":         func(_ *app.Ctx, kind, userID string) *string { return connectionOwner(kind, userID) },
		"getConnectionRow": ConnectionOf,
		"backoffMs": func(_ *app.Ctx, failures int64, base *int64) int64 {
			return BackoffMS(failures, or(base, 0))
		},
		"dueForAttempt": func(_ *app.Ctx, r struct {
			ConsecutiveFailures int64 `json:"consecutiveFailures"`
			LastCheckedAt       *struct {
				Date int64 `json:"$date"`
			} `json:"lastCheckedAt"`
		}, now int64, base *int64) bool {
			conn := row.Connection{ConsecutiveFailures: r.ConsecutiveFailures}
			if r.LastCheckedAt != nil {
				at := dates.Instant(r.LastCheckedAt.Date)
				conn.LastCheckedAt = &at
			}
			return DueForAttempt(conn, now, or(base, 0))
		},
		"recordConnectionOk": RecordConnectionOK,
		"recordConnectionFailure": func(c *app.Ctx, r struct {
			ID                  string `json:"id"`
			ConsecutiveFailures int64  `json:"consecutiveFailures"`
		}, code string) (int64, error) {
			return RecordConnectionFailure(c, row.Connection{ID: r.ID, ConsecutiveFailures: r.ConsecutiveFailures}, code)
		},
		"deleteConnection": func(c *app.Ctx, kind string, userID *string) error {
			c.User = &app.User{ID: or(userID, "")}
			c.Principal = &app.Principal{Scopes: []string{"admin"}}
			return DeleteIntegration(c, kind)
		},
		"vetConnectionTarget": func(c *app.Ctx, kind string, in struct {
			BaseURL string `json:"baseUrl"`
			IsAdmin bool   `json:"isAdmin"`
		}) error {
			c.Principal = &app.Principal{}
			if in.IsAdmin {
				c.Principal.Scopes = []string{"admin"}
			}
			return vetConnectionTarget(context.Background(), c, kind, in.BaseURL)
		},
		// Views and calls of an adapter depend on what a test had registered, a saved token is encrypted with a random
		// IV, and resolveConnection was recorded without the database it asks. The API tests cover all of them.
	}, "listConnectionViews", "toView", "saveConnection", "testConnection", "runOperation", "resolveConnection")
}
