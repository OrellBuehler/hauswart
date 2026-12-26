package core

import (
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Tables that no topic reports. A new table has to be in a topic or here, so it cannot be forgotten.
var notSynced = []string{
	"sessions", "auth_events", "api_tokens", "idempotency_keys", "connections", "calendar_targets", "calendar_links",
	"external_document_sync", "signals", "signal_samples", "external_dates", "pending_reactions", "notification_deliveries",
	"ical_feeds", "guest_links", "finance_sync_state", "cost_link_removals", "two_factor", "recovery_codes", "passkeys",
	"push_subscriptions",
}

func TestSyncCoversEveryTable(t *testing.T) {
	synced := map[string]bool{}
	for _, name := range contract.SyncTopics {
		if len(syncTopics[name].sources) == 0 {
			t.Errorf("topic %s has no sources", name)
		}
		for _, source := range syncTopics[name].sources {
			table, _, _ := strings.Cut(source, " ")
			synced[table] = true
		}
	}
	for _, table := range row.Tables {
		if synced[table.Name] == slices.Contains(notSynced, table.Name) {
			t.Errorf("%s: in a topic %v, listed as not synced %v", table.Name, synced[table.Name], slices.Contains(notSynced, table.Name))
		}
	}
}

func TestSyncAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/sync.json.gz", map[string]any{
		"syncState": func(c *app.Ctx, user, today string) (contract.SyncState, error) {
			c.Today = today
			return SyncState(withUser(c, user))
		},
	})
}
