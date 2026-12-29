package core

import (
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Tables that no topic reports. A new table has to be in a topic or here, so it cannot be forgotten.
var notSynced = []string{
	"sessions", "auth_events", "api_tokens", "idempotency_keys", "connections", "calendar_targets", "calendar_links",
	"external_document_sync", "signals", "signal_samples", "external_dates", "pending_reactions", "notification_deliveries",
	"ical_feeds", "guest_links", "finance_sync_state", "cost_link_removals", "two_factor", "recovery_codes", "passkeys",
	"push_subscriptions", "push_app_devices", "activity_log",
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

// Tables whose rows go with a person and still are the household's, so everybody's topics read them.
var sharedDespiteOwner = []string{"cost_book_participants", "cost_entry_shares", "cost_entry_payers"}

// A row that goes with its person (a foreign key to a user or their connection that cascades) is that person's own: a topic
// that read it for everybody would tell others when something of theirs changes.
func TestSyncReadsWhatIsPersonalForThePerson(t *testing.T) {
	d := golden.NewDB(t).Session()
	for _, name := range contract.SyncTopics {
		for _, source := range syncTopics[name].sources {
			table, _, _ := strings.Cut(source, " ")
			owned, err := db.Value[int](d, `SELECT count(*) FROM pragma_foreign_key_list(?)
				WHERE "table" IN ('users', 'connections') AND on_delete = 'CASCADE'`, table)
			if err != nil {
				t.Fatal(err)
			}
			personal := owned > 0 && !slices.Contains(sharedDespiteOwner, table)
			if personal != strings.Contains(source, "?") {
				t.Errorf("%s reads %q", name, source)
			}
		}
	}
}

func TestSyncCoversCommentsAndAttachments(t *testing.T) {
	var all string
	for _, topic := range syncTopics {
		all += strings.Join(topic.sources, "\n") + "\n"
	}
	for table, kinds := range map[string][]string{"comments": contract.CommentEntityTypes, "attachments": contract.AttachmentOwnerTypes} {
		for _, kind := range kinds {
			if !slices.ContainsFunc(strings.Split(all, "\n"), func(s string) bool {
				return strings.HasPrefix(s, table+" ") && strings.Contains(s, "'"+kind+"'")
			}) {
				t.Errorf("no topic reads the %s of kind %s", table, kind)
			}
		}
	}
}
