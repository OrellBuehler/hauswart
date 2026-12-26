package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/row"
)

// ConnectionOf is the connection of a kind: the person's own, or the household's with a nil user. Nil when there is none.
func ConnectionOf(c *app.Ctx, kind string, userID *string) (*row.Connection, error) {
	panic("not ported: connections/connections.ts getConnectionRow")
}

// ResolveConnection decrypts the token and says what the connection may reach.
func ResolveConnection(c *app.Ctx, conn row.Connection) (ResolvedConnection, error) {
	panic("not ported: connections/connections.ts")
}

// DueForAttempt says whether a failing connection may be tried again; baseMS 0 is the default of a minute.
func DueForAttempt(conn row.Connection, now, baseMS int64) bool {
	panic("not ported: connections/connections.ts")
}

func EnabledConnections(c *app.Ctx, kind string) ([]row.Connection, error) {
	panic("not ported: connections/connections.ts")
}

// RecordConnectionFailure counts a failure and answers how many there are in a row now.
func RecordConnectionFailure(c *app.Ctx, conn row.Connection, code string) (int64, error) {
	panic("not ported: connections/connections.ts")
}

func RecordConnectionOK(c *app.Ctx, id string) error { panic("not ported: connections/connections.ts") }

// BackoffMS is how long to wait after so many failures; baseMS 0 is the default of a minute.
func BackoffMS(failures, baseMS int64) int64 { panic("not ported: connections/connections.ts") }

// connectionOwner is nil for a kind that belongs to the household.
func connectionOwner(kind, userID string) *string {
	panic("not ported: connections/connections.ts ownerFor")
}

// runOperation asks the connection of the kind; an *IntegrationError has become an API error.
func runOperation(ctx context.Context, c *app.Ctx, kind string, userID *string, operation string, query map[string]string) (any, error) {
	panic("not ported: connections/connections.ts")
}
