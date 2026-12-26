package kept

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"maps"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

// The provider reference of an offer says what it came from.
const (
	txPrefix   = "tx:"
	billPrefix = "bill:"
)

// How many back-links one run writes at most.
const linksPerRun = 50

var statNames = []string{"suggestions", "linkSuggestions", "autoAccepted", "assetSuggestions", "tasksCreated", "tasksUpdated",
	"tasksCompleted", "tasksReopened", "tasksArchived", "skipped", "linksWritten", "linksRemoved", "linksFailed"}

var taskStats = map[string]string{"created": "tasksCreated", "updated": "tasksUpdated", "completed": "tasksCompleted", "reopened": "tasksReopened"}

// run is one sync of one connection.
type run struct {
	c      *app.Ctx
	conn   row.Connection
	owner  string
	client *client
	config config
	stats  map[string]int64
}

func newStats() map[string]int64 {
	stats := make(map[string]int64, len(statNames))
	for _, name := range statNames {
		stats[name] = 0
	}
	return stats
}

// logFailure names the code only: messages can carry addresses, and finance data never reaches a log.
func logFailure(event string, err error) { logs.Failed(event, "code", errorCode(err)) }

// remember keeps the first failure of a part, which goes on with its other items.
func remember(first *error, event string, err error) {
	if err != nil {
		logFailure(event, err)
		*first = cmp.Or(*first, err)
	}
}

func isNewer(a string, b *string) bool {
	if b == nil {
		return true
	}
	at, err := time.Parse(time.RFC3339Nano, a)
	than, otherErr := time.Parse(time.RFC3339Nano, *b)
	return err == nil && otherErr == nil && at.After(than)
}

func (r *run) state() (*row.FinanceSyncState, error) {
	s, err := db.Find[row.FinanceSyncState](r.c.DB, "WHERE connection_id = ?", r.conn.ID)
	if s == nil {
		s = &row.FinanceSyncState{}
	}
	return s, err
}

// saveCursor remembers where the next run of a part ("transactions" or "bills") goes on.
func (r *run) saveCursor(part string, since *string, scope string) error {
	_, err := db.InsertOr[row.FinanceSyncState](r.c.DB, db.Set{
		"connection_id": r.conn.ID, part + "_since": since, part + "_scope": scope, "last_run_at": r.c.Instant(),
	}, "ON CONFLICT (connection_id) DO UPDATE SET ("+part+"_since, "+part+"_scope, last_run_at, updated_at) = (excluded."+
		part+"_since, excluded."+part+"_scope, excluded.last_run_at, excluded.updated_at)")
	return err
}

// bookFor is the book a category's transactions go to: the one the settings name for it, else the connection's default
// book, else none (the household's default takes it). A book deleted or archived since counts as none.
func (r *run) bookFor(categoryID *string) (*string, error) {
	if categoryID != nil {
		if own, ok := r.config.CategoryBookMap[*categoryID]; ok {
			if book, err := core.OpenCostBookID(r.c, &own); err != nil || book != nil {
				return book, err
			}
		}
	}
	return core.OpenCostBookID(r.c, r.config.DefaultBookID)
}

// booksScope is a digest of the books the settings name, for a cursor's scope. Which book an offer carries comes from the
// settings, so another choice means reading everything again: waiting offers take the new book, decided ones stay.
func booksScope(byCategory map[string]string, fallback *string) (string, error) {
	entries := [][2]string{}
	for _, id := range slices.Sorted(maps.Keys(byCategory)) {
		entries = append(entries, [2]string{id, byCategory[id]})
	}
	book := ""
	if fallback != nil {
		book = *fallback
	}
	raw, err := json.Marshal([]any{entries, book})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])[:12], err
}

func (r *run) from() string {
	if r.config.SyncFrom != nil {
		return *r.config.SyncFrom
	}
	return r.c.Today[:4] + "-01-01"
}

// offerTransaction turns a transaction of a mapped category into a cost suggestion (in an automatic category into a cost
// entry at once), and one of a purchase category may also become an asset suggestion.
func (r *run) offerTransaction(tx transaction) error {
	if tx.Amount != 0 {
		if seed := transactionToCostSeed(tx, r.config.CategoryMap); seed != nil {
			if err := r.offerCost(*seed, *tx.CategoryID); err != nil {
				return err
			}
		}
	}
	asset := transactionToAssetSuggestion(tx, r.config.PurchaseCategoryIDs, assetMinPrice)
	if asset == nil {
		return nil
	}
	_, created, err := core.RecordSuggestion(r.c, core.SuggestionInput{
		ConnectionID: r.conn.ID, UserID: r.owner, Kind: contract.FinanceSuggestionKindAsset, ProviderRef: txPrefix + tx.ID,
		Payload: contract.AssetSuggestionPayload{Name: asset.Name, PurchaseDate: asset.PurchaseDate, PriceMinor: asset.PriceMinor,
			Currency: asset.Currency, URL: &asset.URL},
	})
	if created {
		r.stats["assetSuggestions"]++
	}
	return err
}

// offerCost books the payment of a bill once: an offer made from the bill gives way, and a decision already taken on the
// bill stands for the payment too.
func (r *run) offerCost(seed costSeed, categoryID string) error {
	book, err := r.bookFor(&categoryID)
	if err != nil {
		return err
	}
	decided := false
	for _, billID := range seed.BillIDs {
		covering, err := core.SuggestionsCoveringBill(r.c, r.conn.ID, billID)
		if err != nil {
			return err
		}
		for _, s := range covering {
			if !strings.HasPrefix(s.ProviderRef, billPrefix) {
				continue
			}
			if s.Status != contract.FinanceSuggestionStatusPending {
				decided = true
			} else if err := core.DiscardSuggestion(r.c, s.ID); err != nil {
				return err
			}
		}
	}
	title := cmp.Or(or(seed.Description), or(seed.Payee), "—")
	input := core.SuggestionInput{
		ConnectionID: r.conn.ID, UserID: r.owner, Kind: contract.FinanceSuggestionKindCost, ProviderRef: txPrefix + seed.ExternalRef,
		BillRefs: seed.BillIDs,
		Payload: contract.CostSuggestionPayload{Source: contract.CostSourceFinanceTransaction, Date: seed.Date,
			AmountMinor: seed.AmountMinor, Currency: seed.Currency, Title: clip(title), Payee: nonEmpty(clip(or(seed.Payee))),
			Category: seed.Category, URL: &seed.URL, BookID: book},
	}
	if decided {
		input.Status = contract.FinanceSuggestionStatusDismissed
	}
	s, created, err := core.RecordSuggestion(r.c, input)
	if err != nil {
		return err
	}
	if decided && created {
		r.stats["skipped"]++
	}
	switch {
	case s.Kind == contract.FinanceSuggestionKindLink:
		// It looks like an entry booked by hand: the person decides, also in an automatic category.
		if created {
			r.stats["linkSuggestions"]++
		}
	case s.Status != contract.FinanceSuggestionStatusPending:
	case slices.Contains(r.config.AutoAcceptCategoryIDs, categoryID):
		if _, err := core.AcceptSuggestion(r.c, r.owner, s.ID, contract.AcceptFinanceSuggestionRequest{BookID: book}); err != nil {
			return err
		}
		r.stats["autoAccepted"]++
	case created:
		r.stats["suggestions"]++
	}
	return nil
}

// or is the text, "" for none.
func or(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// syncTransactions reads the transactions of the mapped and purchase categories since the last run.
func (r *run) syncTransactions(ctx context.Context) error {
	ids := unique(append(slices.Collect(maps.Keys(r.config.CategoryMap)), r.config.PurchaseCategoryIDs...))
	if len(ids) == 0 {
		return nil
	}
	slices.Sort(ids)
	from := r.from()
	books, err := booksScope(r.config.CategoryBookMap, r.config.DefaultBookID)
	if err != nil {
		return err
	}
	scope := strings.Join(append([]string{from, books}, ids...), "|")
	state, err := r.state()
	if err != nil {
		return err
	}
	var since *string
	if or(state.TransactionsScope) == scope {
		since = state.TransactionsSince
	}
	newest := since
	var first error
	for _, categoryID := range ids {
		query := url.Values{"categoryId": {categoryID}, "from": {from}}
		if len(categoryID) > 64 {
			return fail("invalid_input", "categoryId is not valid")
		}
		if since != nil {
			query.Set("updatedSince", *since)
		}
		err := each(ctx, r.client, "/transactions", transactionSchema, query, func(tx transaction) {
			remember(&first, "kept.transaction_failed", r.offerTransaction(tx))
			if isNewer(tx.UpdatedAt, newest) {
				newest = &tx.UpdatedAt
			}
		})
		if err != nil {
			return err
		}
	}
	// A transaction that failed is read again next time (everything is idempotent).
	if first != nil {
		return first
	}
	return r.saveCursor("transactions", newest, scope)
}

func (r *run) creditorAllowed(b bill) bool {
	normal := func(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
	creditor := normal(or(b.CreditorName))
	return len(r.config.BillCreditorFilter) == 0 ||
		slices.ContainsFunc(r.config.BillCreditorFilter, func(c string) bool { return normal(c) == creditor })
}

// followBill keeps the task of a bill in step with it. A bill without a due date cannot be a task.
func (r *run) followBill(b bill, fallbackDueDate string) error {
	due := cmp.Or(or(b.DueDate), fallbackDueDate)
	if due == "" {
		r.stats["skipped"]++
		return nil
	}
	status := taskStatusOf(b)
	// What is still to pay while it needs paying; the invoiced total once it is settled.
	amount := b.Amount
	if (status == "open" || status == "overdue") && b.RemainingAmount != nil {
		amount = b.RemainingAmount
	}
	outcome, _, err := core.UpsertFinanceBillTask(r.c, core.BillTaskInput{
		ConnectionID: r.conn.ID, Kind: kind, OwnerID: r.owner, BillID: b.ID, Title: billTitle(b), DueDate: due, Status: status,
		AmountMinor: amount, Currency: b.Currency, URL: &b.URL,
	})
	if name, counted := taskStats[outcome]; counted && err == nil {
		r.stats[name]++
	}
	return err
}

// recheckBill brings the task of a bill that left the open list up to date, and archives it when Kept no longer knows it.
func (r *run) recheckBill(ctx context.Context, task core.BillTaskRef) error {
	b, err := r.client.bill(ctx, task.BillID)
	if err != nil && errorCode(err) == "not_found" {
		if _, err := core.UpdateTask(r.c, task.TaskID, contract.UpdateTaskRequest{Archived: new(true)}); err != nil {
			return err
		}
		r.stats["tasksArchived"]++
		return nil
	}
	if err != nil {
		return err
	}
	return r.followBill(b, task.DueDate)
}

// syncBillTasks makes tasks of the open and overdue bills and follows those that left that list.
func (r *run) syncBillTasks(ctx context.Context) error {
	seen := map[string]bool{}
	var first error
	err := each(ctx, r.client, "/bills", billSchema, url.Values{"status": {"open,overdue"}}, func(b bill) {
		seen[b.ID] = true
		if r.creditorAllowed(b) {
			remember(&first, "kept.bill_failed", r.followBill(b, ""))
		}
	})
	// Without the full list, "not listed" would mean nothing.
	if err = cmp.Or(err, first); err != nil {
		return err
	}
	tasks, err := core.ActiveBillTasks(r.c, r.conn.ID)
	if err != nil {
		return err
	}
	for _, task := range tasks {
		// Settled tasks need no more calls: a bill that becomes payable again shows up in the open list.
		if !seen[task.BillID] && task.Status != "paid" && task.Status != "cancelled" {
			remember(&first, "kept.bill_failed", r.recheckBill(ctx, task))
		}
	}
	return first
}

// offerPaidBill offers a paid invoice as a cost, unless a transaction covers it.
func (r *run) offerPaidBill(b bill, date string, book *string) error {
	own := billPrefix + b.ID
	covering, err := core.SuggestionsCoveringBill(r.c, r.conn.ID, b.ID)
	if err != nil || slices.ContainsFunc(covering, func(s row.FinanceSuggestion) bool { return s.ProviderRef != own }) {
		return err
	}
	var payee *string
	if b.CreditorName != nil {
		payee = new(clip(*b.CreditorName))
	}
	s, created, err := core.RecordSuggestion(r.c, core.SuggestionInput{
		ConnectionID: r.conn.ID, UserID: r.owner, Kind: contract.FinanceSuggestionKindCost, ProviderRef: own, BillRefs: []string{b.ID},
		Payload: contract.CostSuggestionPayload{Source: contract.CostSourceFinanceBill, Date: date, AmountMinor: *b.Amount,
			Currency: b.Currency, Title: billTitle(b), Payee: payee, Category: *r.config.BillCostCategory, URL: &b.URL, BookID: book},
	})
	switch {
	case !created:
	case s.Kind == contract.FinanceSuggestionKindLink:
		r.stats["linkSuggestions"]++
	default:
		r.stats["suggestions"]++
	}
	return err
}

// syncPaidBills offers the paid invoices as costs, when a category is set for them.
func (r *run) syncPaidBills(ctx context.Context) error {
	if r.config.BillCostCategory == nil {
		return nil
	}
	from := r.from()
	// Invoices have no category of their own: they go to the default book, so only that is in the scope.
	books, err := booksScope(nil, r.config.DefaultBookID)
	if err != nil {
		return err
	}
	scope := strings.Join([]string{from, *r.config.BillCostCategory, books}, "|")
	book, err := r.bookFor(nil)
	if err != nil {
		return err
	}
	state, err := r.state()
	if err != nil {
		return err
	}
	var since *string
	if or(state.BillsScope) == scope {
		since = state.BillsSince
	}
	newest := since
	query := url.Values{"status": {"paid"}}
	if since != nil {
		query.Set("updatedSince", *since)
	}
	var first error
	err = each(ctx, r.client, "/bills", billSchema, query, func(b bill) {
		if isNewer(b.UpdatedAt, newest) {
			newest = &b.UpdatedAt
		}
		if b.Kind != "invoice" || b.Amount == nil || *b.Amount == 0 || !r.creditorAllowed(b) {
			return
		}
		date := cmp.Or(or(b.LastPaymentDate), or(b.DueDate), or(b.IssueDate), r.c.Today)
		if date >= from {
			remember(&first, "kept.bill_failed", r.offerPaidBill(b, date, book))
		}
	})
	if err = cmp.Or(err, first); err != nil {
		return err
	}
	return r.saveCursor("bills", newest, scope)
}

// Failures that retrying will not fix: the item is gone, or Kept takes no more links on it.
var permanent = map[string]bool{"not_found": true, "conflict": true, "invalid_input": true}

type pendingLink struct {
	row.CostEntry
	AssetName *string
}

func (r *run) removeLinks(ctx context.Context) error {
	removals, err := db.List[row.CostLinkRemoval](r.c.DB, "WHERE connection_id = ? ORDER BY created_at LIMIT ?", r.conn.ID, linksPerRun)
	if err != nil {
		return err
	}
	for _, removal := range removals {
		// A link Kept no longer has is as good as removed.
		if err := r.client.deleteLink(ctx, removal.LinkID); err != nil && errorCode(err) != "not_found" {
			r.stats["linksFailed"]++
			logFailure("kept.link_remove_failed", err)
			return err
		}
		if _, err := db.Delete[row.CostLinkRemoval](r.c.DB, "WHERE id = ?", removal.ID); err != nil {
			return err
		}
		r.stats["linksRemoved"]++
	}
	return nil
}

func (r *run) writeLink(ctx context.Context, origin string, p pendingLink) error {
	entity, id := "transactions", strings.TrimPrefix(*p.ProviderRef, txPrefix)
	if billID, ok := strings.CutPrefix(*p.ProviderRef, billPrefix); ok {
		entity, id = "bills", billID
	}
	label := p.Title
	if p.AssetName != nil && *p.AssetName != "" {
		label += " (" + *p.AssetName + ")"
	}
	linkID, err := r.client.upsertLink(ctx, entity, id, clip(label), origin+"/costs/"+p.ID)
	if err != nil {
		return err
	}
	there, err := db.Count[row.CostEntry](r.c.DB, "WHERE id = ?", p.ID)
	if err != nil {
		return err
	}
	if there == 0 {
		// Deleted while the link was being written: take it back at once, or queue the removal.
		if err := r.client.deleteLink(ctx, linkID); err != nil {
			logFailure("kept.link_remove_failed", err)
			_, err = db.Insert[row.CostLinkRemoval](r.c.DB, db.Set{"connection_id": r.conn.ID, "link_id": linkID})
			return err
		}
		return nil
	}
	// Marked current only when nothing changed meanwhile; otherwise the next run refreshes the label.
	marked, err := db.Update[row.CostEntry](r.c.DB, db.Set{"provider_link_id": linkID, "link_synced_at": r.c.Instant(), "updated_at": p.UpdatedAt},
		"WHERE id = ? AND updated_at = ?", p.ID, p.UpdatedAt)
	if err == nil && len(marked) == 0 {
		_, err = db.Update[row.CostEntry](r.c.DB, db.Set{"provider_link_id": linkID, "updated_at": p.UpdatedAt}, "WHERE id = ?", p.ID)
	}
	if err == nil {
		r.stats["linksWritten"]++
	}
	return err
}

// syncLinks removes the back-links of deleted entries and writes those of booked ones. What fails stays queued for the
// next run; a failure of the connection itself stops the round, so that a broken token is not hammered.
func (r *run) syncLinks(ctx context.Context) error {
	if err := r.removeLinks(ctx); err != nil {
		return err
	}
	pending, err := db.Query[pendingLink](r.c.DB, "SELECT "+row.CostEntryTable.Cols("e")+", a.name FROM cost_entries e"+
		" LEFT JOIN assets a ON a.id = e.asset_id WHERE e.provider_connection_id = ? AND e.provider_ref IS NOT NULL"+
		" AND e.link_synced_at IS NULL ORDER BY e.created_at LIMIT ?", r.conn.ID, linksPerRun)
	if err != nil {
		return err
	}
	origin := appOrigin()
	if len(pending) > 0 && origin == "" {
		logs.Warn("kept.link_skipped", "code", "no_origin")
		return nil
	}
	for _, p := range pending {
		err := r.writeLink(ctx, origin, p)
		if err == nil {
			continue
		}
		r.stats["linksFailed"]++
		logFailure("kept.link_failed", err)
		if !permanent[errorCode(err)] {
			return err
		}
		// Nothing to retry.
		if _, err := db.Update[row.CostEntry](r.c.DB, db.Set{"link_synced_at": r.c.Instant(), "updated_at": p.UpdatedAt},
			"WHERE id = ?", p.ID); err != nil {
			return err
		}
	}
	return nil
}

type flight struct {
	done   chan struct{}
	result core.FinanceSyncResult
	err    error
}

var (
	flightsMu sync.Mutex
	flights   = map[string]*flight{}
)

// syncConnection runs one sync of a person's connection. A second call while one is running shares its result.
func syncConnection(ctx context.Context, c *app.Ctx, conn row.Connection) (core.FinanceSyncResult, error) {
	flightsMu.Lock()
	if f := flights[conn.ID]; f != nil {
		flightsMu.Unlock()
		<-f.done
		return f.result, f.err
	}
	f := &flight{done: make(chan struct{})}
	flights[conn.ID] = f
	flightsMu.Unlock()
	defer func() {
		flightsMu.Lock()
		delete(flights, conn.ID)
		flightsMu.Unlock()
		close(f.done)
	}()
	f.result, f.err = runSync(ctx, c, conn)
	return f.result, f.err
}

func (r *run) open() error {
	if r.conn.UserID == nil {
		return fail("invalid_input", "no owner")
	}
	r.owner = *r.conn.UserID
	resolved, err := core.ResolveConnection(r.c, r.conn)
	if err != nil {
		return err
	}
	r.client, err = newClient(resolved)
	r.config = storedConfig(r.conn.Config)
	return err
}

// runSync syncs transactions, bills and back-links, each part on its own so that one failing does not stop the others, and
// records the outcome as the connection's health. A failure of Kept is a result, not an error.
func runSync(ctx context.Context, c *app.Ctx, conn row.Connection) (core.FinanceSyncResult, error) {
	r := &run{c: c, conn: conn, stats: newStats()}
	var first error
	if err := r.open(); err != nil {
		remember(&first, "kept.sync_failed", err)
	} else {
		remember(&first, "kept.transactions_failed", r.syncTransactions(ctx))
		if r.config.BillTasks {
			remember(&first, "kept.bills_failed", r.syncBillTasks(ctx))
		}
		remember(&first, "kept.paid_bills_failed", r.syncPaidBills(ctx))
		remember(&first, "kept.links_failed", r.syncLinks(ctx))
	}
	if first == nil {
		return core.FinanceSyncResult{OK: true, Stats: r.stats}, core.RecordConnectionOK(c, conn.ID)
	}
	_, err := core.RecordConnectionFailure(c, conn, errorCode(first))
	return core.FinanceSyncResult{Stats: r.stats,
		Error: &core.IntegrationError{Code: errorCode(first), Message: describe(first)}}, err
}
