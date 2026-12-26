package kept

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	noon   = int64(1781517600000) // Monday, 2026-06-15, noon in Zurich
	day    = int64(86_400_000)
	origin = "https://hauswart.example.org"
)

// env is a database with the adapter registered and a fake Kept.
type env struct {
	t    *testing.T
	data *db.DB
	c    *app.Ctx
	f    *fake
}

func newEnv(t *testing.T) *env {
	t.Helper()
	t.Setenv("NODE_ENV", "test")
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	t.Setenv("ORIGIN", origin)
	netguard.SetTestPolicy(true, nil)
	t.Cleanup(func() { netguard.SetTestPolicy(false, nil) })
	t.Cleanup(Register())
	data := golden.NewDB(t)
	return &env{t: t, data: data, c: app.New(data.Session(), noon), f: newFake(t)}
}

func must[T any](t *testing.T, value T, err error) T {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	return value
}

// same compares two values by their JSON.
func (e *env) same(what string, got, want any) {
	e.t.Helper()
	normal := func(v any) string {
		raw, err := json.Marshal(v)
		var decoded any
		if err := json.Unmarshal(must(e.t, raw, err), &decoded); err != nil {
			e.t.Fatal(err)
		}
		raw, err = json.Marshal(decoded, json.Deterministic(true))
		return string(must(e.t, raw, err))
	}
	if a, b := normal(got), normal(want); a != b {
		e.t.Errorf("%s: %s, want %s", what, a, b)
	}
}

// parse reads a request the way the API does.
func parse[T any](e *env, s *schema.S, body map[string]any) T {
	e.t.Helper()
	raw, err := json.Marshal(body)
	v, err := schema.ParseJSON(must(e.t, raw, err))
	if err != nil {
		e.t.Fatal(err)
	}
	out, issues, err := schema.ParseInto[T](s, v)
	if err != nil || len(issues) > 0 {
		e.t.Fatal(issues, err)
	}
	return out
}

func (e *env) user(name, role string) string {
	e.t.Helper()
	u, err := db.Insert[row.User](e.c.DB, db.Set{"username": strings.ToLower(name), "display_name": name, "password_hash": "x", "role": role})
	return must(e.t, u, err).ID
}

// connect saves the person's connection to the fake, as the settings page does.
func (e *env) connect(userID string, settings map[string]any, change ...func(*contract.SaveIntegrationRequest)) row.Connection {
	e.t.Helper()
	in := contract.SaveIntegrationRequest{BaseURL: e.f.URL, Token: new(e.f.token), Config: settings}
	for _, f := range change {
		f(&in)
	}
	c := *e.c
	c.User, c.Principal = &app.User{ID: userID}, &app.Principal{Scopes: []string{"admin"}}
	_, err := core.SaveIntegration(e.t.Context(), &c, kind, in)
	if err != nil {
		e.t.Fatal(err)
	}
	return e.connection(userID)
}

func (e *env) connection(userID string) row.Connection {
	e.t.Helper()
	conn, err := core.ConnectionOf(e.c, kind, &userID)
	if err != nil || conn == nil {
		e.t.Fatal("no connection", err)
	}
	return *conn
}

// setup is a person with a connection.
func (e *env) setup(settings map[string]any) string {
	e.t.Helper()
	userID := e.user("Anna", "member")
	e.connect(userID, settings)
	return userID
}

func (e *env) run(userID string) core.FinanceSyncResult {
	e.t.Helper()
	result, err := syncConnection(e.t.Context(), e.c, e.connection(userID))
	return must(e.t, result, err)
}

// ran runs a sync that succeeds and checks some of what it counted.
func (e *env) ran(userID string, stats map[string]int64) {
	e.t.Helper()
	result := e.run(userID)
	if !result.OK {
		e.t.Error("failed:", result.Error)
	}
	for name, n := range stats {
		if result.Stats[name] != n {
			e.t.Errorf("%s = %d, want %d (%v)", name, result.Stats[name], n, result.Stats)
		}
	}
}

func (e *env) failed(userID, code string) core.FinanceSyncResult {
	e.t.Helper()
	result := e.run(userID)
	if result.OK || result.Error == nil || result.Error.Code != code {
		e.t.Errorf("got %+v %v, want the failure %s", result, result.Error, code)
	}
	return result
}

func (e *env) suggestions(where string, args ...any) []row.FinanceSuggestion {
	e.t.Helper()
	found, err := db.List[row.FinanceSuggestion](e.c.DB, "WHERE "+where+" ORDER BY provider_ref", args...)
	return must(e.t, found, err)
}

// pending is the person's waiting suggestions of a kind, of any with "".
func (e *env) pending(userID, ofKind string) []row.FinanceSuggestion {
	e.t.Helper()
	return e.suggestions("user_id = ? AND status = 'pending' AND (? = '' OR kind = ?)", userID, ofKind, ofKind)
}

func refs(found []row.FinanceSuggestion) []string {
	out := []string{}
	for _, s := range found {
		out = append(out, s.ProviderRef)
	}
	return out
}

func (e *env) refs(userID, ofKind string, want ...string) {
	e.t.Helper()
	if got := refs(e.pending(userID, ofKind)); !slices.Equal(got, want) {
		e.t.Errorf("pending %s: %v, want %v", ofKind, got, want)
	}
}

func (e *env) payload(s row.FinanceSuggestion) (out map[string]any) {
	e.t.Helper()
	if err := json.Unmarshal(s.Payload, &out); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func (e *env) offer(userID, ref string) row.FinanceSuggestion {
	e.t.Helper()
	found := e.suggestions("user_id = ? AND provider_ref = ?", userID, ref)
	if len(found) != 1 {
		e.t.Fatalf("%d suggestions of %s", len(found), ref)
	}
	return found[0]
}

func (e *env) accept(userID string, s row.FinanceSuggestion, body ...contract.AcceptFinanceSuggestionRequest) core.AcceptedSuggestion {
	e.t.Helper()
	var in contract.AcceptFinanceSuggestionRequest
	if len(body) > 0 {
		in = body[0]
	}
	out, err := core.AcceptSuggestion(e.c, userID, s.ID, in)
	return must(e.t, out, err)
}

func (e *env) dismiss(userID string, s row.FinanceSuggestion) {
	e.t.Helper()
	c := *e.c
	c.User = &app.User{ID: userID}
	if _, err := core.DismissFinanceSuggestion(&c, s.ID); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) entries() []row.CostEntry {
	e.t.Helper()
	found, err := db.List[row.CostEntry](e.c.DB, "ORDER BY provider_ref, created_at")
	return must(e.t, found, err)
}

func (e *env) entry(id string) row.CostEntry {
	e.t.Helper()
	found, err := db.Get[row.CostEntry](e.c.DB, id)
	if err != nil || found == nil {
		e.t.Fatal("no entry", err)
	}
	return *found
}

func (e *env) tasks() []row.Task {
	e.t.Helper()
	found, err := db.List[row.Task](e.c.DB, "ORDER BY external_ref")
	return must(e.t, found, err)
}

func (e *env) task(id string) contract.Task {
	e.t.Helper()
	task, err := core.GetTask(e.c, id)
	return must(e.t, task, err)
}

func (e *env) book(name string) string {
	e.t.Helper()
	id, err := db.Value[string](e.c.DB, "SELECT id FROM cost_books WHERE name = ?", name)
	return must(e.t, id, err)
}

func (e *env) count(table string) int64 {
	e.t.Helper()
	n, err := db.Value[int64](e.c.DB, "SELECT count(*) FROM "+table)
	return must(e.t, n, err)
}

func (e *env) exec(statement string, args ...any) {
	e.t.Helper()
	if _, err := e.c.DB.Exec(statement, args...); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) cursor() *string {
	e.t.Helper()
	found, err := db.Find[row.FinanceSyncState](e.c.DB, "")
	if err != nil || found == nil {
		must(e.t, 0, err)
		return nil
	}
	return found.TransactionsSince
}

// queries is one parameter of the reads of a list.
func (e *env) queries(path, name string) (out []string) {
	for _, r := range e.f.to(path, "GET") {
		out = append(out, r.query.Get(name))
	}
	return out
}

var mapped = map[string]any{"cat-repair": "repair", "cat-utilities": "utilities"}

// with is the mapped categories and more settings.
func with(more ...any) map[string]any {
	out := map[string]any{"categoryMap": mapped}
	for i := 0; i < len(more); i += 2 {
		out[more[i].(string)] = more[i+1]
	}
	return out
}

func utilities(x *fakeTx) { x.CategoryID = new("cat-utilities") }

func TestSyncTransactions(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with())
	e.f.transactions = []fakeTx{
		newTx("t1", func(x *fakeTx) {
			x.Amount, x.Description, x.CounterpartyName, x.BookingDate = -12050, new("Rechnung Sanitär"), new("Muster  Sanitär AG"), "2026-05-12"
		}),
		newTx("t2", func(x *fakeTx) { x.CategoryID, x.Amount = new("cat-other"), -999 }),
		newTx("t3", func(x *fakeTx) { x.CategoryID = nil }),
		newTx("t4", func(x *fakeTx) { x.Amount, x.Description = 3000, new("Rückerstattung") }),
		newTx("t5", func(x *fakeTx) { x.Amount = 0 }),
		newTx("t6", utilities, func(x *fakeTx) { x.Amount, x.Description, x.CounterpartyName = -8800, nil, new("Beispiel Energie") }),
	}
	e.ran(user, map[string]int64{"suggestions": 3, "autoAccepted": 0})
	e.refs(user, "cost", "tx:t1", "tx:t4", "tx:t6")
	e.same("cost offer", e.payload(e.offer(user, "tx:t1")), map[string]any{
		"source": "finance_transaction", "date": "2026-05-12", "amountMinor": 12050, "currency": "CHF", "title": "Rechnung Sanitär",
		"payee": "Muster Sanitär AG", "category": "repair", "url": "https://kept.example.org/accounts/acc-0001?tx=t1",
		"assetId": nil, "bookId": nil,
	})
	// A refund is a negative expense; without a description the payee is the title.
	refund, energy := e.payload(e.offer(user, "tx:t4")), e.payload(e.offer(user, "tx:t6"))
	e.same("refund", []any{refund["amountMinor"], refund["title"]}, []any{-3000, "Rückerstattung"})
	e.same("energy", []any{energy["category"], energy["title"]}, []any{"utilities", "Beispiel Energie"})
}

func TestSyncReadsWhatIsMappedSinceTheStart(t *testing.T) {
	e := newEnv(t)
	user := e.setup(map[string]any{"categoryMap": map[string]any{"cat-repair": "repair"},
		"purchaseCategoryIds": []string{"cat-home"}, "syncFrom": "2026-03-01"})
	e.f.transactions = []fakeTx{
		newTx("old", func(x *fakeTx) { x.BookingDate = "2026-02-28" }),
		newTx("new", func(x *fakeTx) { x.BookingDate = "2026-03-01" }),
		newTx("other", func(x *fakeTx) { x.CategoryID = new("cat-other") }),
	}
	e.ran(user, nil)
	e.refs(user, "cost", "tx:new")
	e.same("categories", e.queries("/transactions", "categoryId"), []string{"cat-home", "cat-repair"})
	e.same("from", e.queries("/transactions", "from"), []string{"2026-03-01", "2026-03-01"})
	if e.f.to("/transactions", "GET")[0].header.Get("Authorization") != "Bearer "+e.f.token || len(e.f.to("/bills", "")) != 0 {
		t.Error(e.f.to("", ""))
	}

	// Without a start date: the first of January of the current year, also as the years pass.
	e.connect(user, with())
	e.f.transactions = []fakeTx{newTx("late", func(x *fakeTx) { x.BookingDate = "2026-12-30" })}
	for _, at := range []struct {
		after int64
		from  string
	}{{0, "2026-01-01"}, {400, "2027-01-01"}} {
		e.c = app.New(e.c.DB, noon+at.after*day)
		e.f.forget()
		e.ran(user, nil)
		if got := e.queries("/transactions", "from"); got[0] != at.from {
			t.Error(at.after, got)
		}
	}
}

func TestSyncNothingMapped(t *testing.T) {
	e := newEnv(t)
	user := e.setup(map[string]any{})
	e.ran(user, nil)
	if requests := e.f.to("", ""); len(requests) != 0 {
		t.Error(requests)
	}
}

func TestSyncCursor(t *testing.T) {
	e := newEnv(t)
	user := e.setup(map[string]any{"categoryMap": map[string]any{"cat-repair": "repair"}})
	at := func(day, title string) func(*fakeTx) {
		return func(x *fakeTx) { x.UpdatedAt, x.Description = "2026-05-"+day+"T10:00:00.000Z", new(title) }
	}
	e.f.transactions = []fakeTx{newTx("t1", at("01", "Alt"))}
	e.ran(user, map[string]int64{"suggestions": 1})
	e.same("cursor", e.cursor(), "2026-05-01T10:00:00.000Z")

	// Only what changed is read, and it updates what still waits.
	e.f.forget()
	e.f.transactions = []fakeTx{newTx("t1", at("02", "Neu")), newTx("t2", at("03", "Zwei"))}
	e.ran(user, map[string]int64{"suggestions": 1})
	e.same("since", e.queries("/transactions", "updatedSince"), []string{"2026-05-01T10:00:00.000Z"})
	e.refs(user, "", "tx:t1", "tx:t2")
	e.same("title", e.payload(e.offer(user, "tx:t1"))["title"], "Neu")
	e.ran(user, map[string]int64{"suggestions": 0})

	// A dismissed transaction stays dismissed, whatever changes.
	e.dismiss(user, e.offer(user, "tx:t1"))
	e.f.transactions[0] = newTx("t1", at("09", "Geändert"))
	e.ran(user, map[string]int64{"suggestions": 0})
	dismissed := e.offer(user, "tx:t1")
	e.same("dismissed", []any{dismissed.Status, e.payload(dismissed)["title"]}, []any{"dismissed", "Neu"})

	// A category added later starts over: the cursor belongs to its scope.
	e.f.transactions = append(e.f.transactions, newTx("u1", utilities, at("01", "Alt")))
	e.ran(user, nil)
	e.refs(user, "", "tx:t2")
	e.connect(user, with())
	e.f.forget()
	e.ran(user, nil)
	e.same("since", e.queries("/transactions", "updatedSince"), []string{"", ""})
	e.refs(user, "", "tx:t2", "tx:u1")
}

func TestSyncPagesThroughEverything(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with())
	for i := range 230 {
		e.f.transactions = append(e.f.transactions, newTx(fmt.Sprint("t", i), func(x *fakeTx) { x.BookingDate = "2026-05-01" }))
	}
	e.ran(user, map[string]int64{"suggestions": 230})
	if n := len(e.f.to("/transactions", "")); n <= 2 {
		t.Error(n)
	}
}

func TestSyncBooksByItself(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with("autoAcceptCategoryIds", []string{"cat-utilities"}))
	e.f.transactions = []fakeTx{newTx("t1"), newTx("t2", utilities, func(x *fakeTx) { x.Amount, x.Description = -8800, new("Nebenkosten") })}
	e.ran(user, map[string]int64{"suggestions": 1, "autoAccepted": 1})
	e.refs(user, "", "tx:t1")
	entries := e.entries()
	if len(entries) != 1 {
		t.Fatal(entries)
	}
	got := entries[0]
	e.same("entry", []any{got.Title, got.Category, got.AmountMinor, got.PaidByUserID, got.SplitMode, got.Source, got.ProviderRef, got.CreatedBy, got.BookID},
		[]any{"Nebenkosten", "utilities", 8800, user, "ownership", "finance_transaction", "tx:t2", user, e.book("Wohnung")})
	e.same("suggestion", e.offer(user, "tx:t2").AcceptedEntityID, got.ID)

	// Once, also when the cost is deleted afterwards.
	e.ran(user, map[string]int64{"autoAccepted": 0})
	if err := core.DeleteCost(e.c, got.ID); err != nil {
		t.Fatal(err)
	}
	e.f.transactions[1].UpdatedAt = "2026-09-30T10:00:00.000Z"
	e.ran(user, map[string]int64{"autoAccepted": 0})
	if len(e.entries()) != 0 {
		t.Error(e.entries())
	}
}

func TestSyncKeepsWhatCannotBeBooked(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with("autoAcceptCategoryIds", []string{"cat-repair"}))
	e.f.transactions = []fakeTx{newTx("t1")}
	// An entry of the same item exists already, so booking it again conflicts.
	_, err := db.Insert[row.CostEntry](e.c.DB, db.Set{"book_id": e.book("Wohnung"), "date": "2026-05-01", "title": "schon da",
		"amount_minor": 1, "currency": "CHF", "category": "repair", "provider_connection_id": e.connection(user).ID, "provider_ref": "tx:t1"})
	if err != nil {
		t.Fatal(err)
	}
	if result := e.run(user); result.OK {
		t.Error("succeeded")
	}
	e.refs(user, "", "tx:t1")
	// The cursor did not move, so it is read again next time.
	e.same("cursor", e.cursor(), nil)
}

func TestSyncPurchases(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with("purchaseCategoryIds", []string{"cat-home"}))
	home := func(amount int64, description *string) func(*fakeTx) {
		return func(x *fakeTx) {
			x.CategoryID, x.Amount, x.Description, x.BookingDate = new("cat-home"), amount, description, "2026-02-01"
		}
	}
	e.f.transactions = []fakeTx{
		newTx("p1", home(-89900, new("Geschirrspüler G7000"))), newTx("p2", home(-4900, new("Kabel"))),
		newTx("p3", home(20000, new("Rückerstattung"))),
		newTx("p4", home(-50000, nil), func(x *fakeTx) { x.CounterpartyName = nil }),
	}
	e.ran(user, map[string]int64{"assetSuggestions": 1})
	e.refs(user, "asset", "tx:p1")
	// The category is not mapped, so no cost is offered.
	e.refs(user, "cost")
	offered := e.offer(user, "tx:p1")
	e.same("asset offer", e.payload(offered), map[string]any{"name": "Geschirrspüler G7000", "purchaseDate": "2026-02-01",
		"priceMinor": 89900, "currency": "CHF", "url": "https://kept.example.org/accounts/acc-0001?tx=p1"})
	accepted := e.accept(user, offered, contract.AcceptFinanceSuggestionRequest{Name: new("Miele Geschirrspüler")})
	asset, err := db.Get[row.Asset](e.c.DB, accepted.ID)
	e.same("asset", []any{must(t, asset, err).Name, asset.PurchaseDate}, []any{"Miele Geschirrspüler", "2026-02-01"})

	// A mapped purchase category offers both, and accepting ties them together.
	e.connect(user, map[string]any{"categoryMap": map[string]any{"cat-home": "purchase"}, "purchaseCategoryIds": []string{"cat-home"}})
	e.f.transactions = []fakeTx{newTx("p5", home(-89900, new("Backofen")))}
	e.ran(user, nil)
	cost, made := e.pending(user, "cost")[0], e.pending(user, "asset")[0]
	oven := e.accept(user, made)
	entry := e.entry(e.accept(user, cost).ID)
	e.same("cost of the asset", []any{entry.Category, entry.AssetID}, []any{"purchase", oven.ID})
}

func billsOn(more ...any) map[string]any { return with(append([]any{"billTasks", true}, more...)...) }

func TestSyncBillTasks(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billsOn())
	connection := e.connection(user).ID
	e.f.bills = []fakeBill{newBill("b1", func(b *fakeBill) {
		b.InvoiceNumber, b.Amount, b.RemainingAmount, b.DueDate = new("INV-7"), new(int64(45000)), new(int64(45000)), new("2026-07-01")
	})}
	e.ran(user, map[string]int64{"tasksCreated": 1})
	tasks := e.tasks()
	if len(tasks) != 1 {
		t.Fatal(tasks)
	}
	task := e.task(tasks[0].ID)
	e.same("task", []any{task.Title, task.Category, task.AssigneeUserID, task.AssignMode, task.Source, task.ExternalSource, task.ExternalRef, task.ExternalURL},
		[]any{"Muster Verwaltung AG: INV-7", "payment", user, "fixed", "kept", "finance_bill", connection + ":b1", "https://kept.example.org/bills/b1"})
	e.same("trigger", task.Trigger, map[string]any{"v": 1, "type": "kept_bill", "billId": "b1", "dueDate": "2026-07-01", "status": "open"})
	if !strings.Contains(task.DescriptionMd, "450.00") {
		t.Error(task.DescriptionMd)
	}
	e.same("status", e.queries("/bills", "status")[0], "open,overdue")
	e.ran(user, map[string]int64{"tasksCreated": 0, "tasksUpdated": 0})

	// Partly paid and past due: what is still to pay, and overdue.
	e.f.bills = []fakeBill{newBill("b1", func(b *fakeBill) {
		b.Status, b.Amount, b.PaidAmount, b.RemainingAmount = "partially_paid", new(int64(45000)), 20000, new(int64(25000))
		b.DueDate, b.Overdue = new("2026-06-01"), true
	})}
	e.ran(user, map[string]int64{"tasksUpdated": 1})
	task = e.task(tasks[0].ID)
	if !strings.Contains(task.DescriptionMd, "250.00") || task.State == nil || task.State.Status != "overdue" ||
		!slices.Contains(task.State.Reasons, "bill_overdue") {
		t.Errorf("%s %+v", task.DescriptionMd, task.State)
	}
}

func TestSyncBillsPaidCancelledAndGone(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billsOn())
	paid := func(b *fakeBill) {
		b.Status, b.PaidAmount, b.RemainingAmount, b.LastPaymentDate = "paid", 12345, new(int64(0)), new("2026-06-20")
	}
	cancelled := func(b *fakeBill) { b.Status = "cancelled" }
	e.f.bills = []fakeBill{newBill("b1")}
	e.ran(user, map[string]int64{"tasksCreated": 1})
	id := e.tasks()[0].ID

	e.f.bills = []fakeBill{newBill("b1", paid)}
	e.ran(user, map[string]int64{"tasksCompleted": 1})
	completions, err := db.List[row.TaskCompletion](e.c.DB, "WHERE task_id = ?", id)
	if done := must(t, completions, err); len(done) != 1 || done[0].Source != "kept" || done[0].Kind != "done" ||
		done[0].UserID != nil || done[0].RevokedAt != nil {
		t.Fatalf("%+v", done)
	}
	task := e.task(id)
	// A settled task keeps the invoiced total.
	if task.ArchivedAt != nil || *task.Trigger.Status != "paid" || task.State.Status != "ok" || !strings.Contains(task.DescriptionMd, "123.45") {
		t.Errorf("%+v", task)
	}
	// The next run does not ask about it again, nor complete twice.
	e.f.forget()
	e.ran(user, map[string]int64{"tasksCompleted": 0})
	if len(e.f.to("/bills/b1", "")) != 0 || e.count("task_completions") != 1 {
		t.Error(e.f.to("/bills/b1", ""))
	}

	// Payable again takes the completion back.
	e.f.bills = []fakeBill{newBill("b1")}
	e.ran(user, map[string]int64{"tasksReopened": 1})
	task = e.task(id)
	if *task.Trigger.Status != "open" || slices.Contains(task.State.Reasons, "completed") {
		t.Errorf("%+v", task.State)
	}

	e.f.bills = []fakeBill{newBill("b1", cancelled)}
	e.ran(user, nil)
	task = e.task(id)
	e.same("cancelled", []any{task.Trigger.Status, task.State.Status, task.State.Reasons}, []any{"cancelled", "ok", []string{"completed", "bill_cancelled"}})
}

func TestSyncBillsWhichBecomeTasks(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billsOn("billCreditorFilter", []string{"muster verwaltung ag"}))
	e.f.bills = []fakeBill{
		newBill("b1"),
		newBill("b2", func(b *fakeBill) { b.CreditorName = new("Beispiel Energie AG") }),
		newBill("b3", func(b *fakeBill) { b.CreditorName = nil }),
		newBill("b4", func(b *fakeBill) { b.DueDate = nil }),
		newBill("b5", func(b *fakeBill) { b.Kind, b.Status, b.Amount = "credit_note", "credit_due", new(int64(5000)) }),
	}
	e.ran(user, map[string]int64{"tasksCreated": 1, "skipped": 1})
	if tasks := e.tasks(); len(tasks) != 1 || !strings.HasSuffix(*tasks[0].ExternalRef, ":b1") {
		t.Error(tasks)
	}

	// Bills are read only when bill tasks are on.
	e.connect(user, with())
	e.f.forget()
	e.ran(user, map[string]int64{"tasksCreated": 0})
	if len(e.f.to("/bills", "")) != 0 {
		t.Error(e.f.to("/bills", ""))
	}
}

func TestSyncArchivesAndLeavesAlone(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billsOn())
	e.f.bills = []fakeBill{newBill("b1"), newBill("b2"), newBill("b3")}
	e.ran(user, map[string]int64{"tasksCreated": 3})
	// A task somebody archived is not touched, and its bill not read again.
	e.exec("UPDATE tasks SET archived_at = ? WHERE external_ref LIKE '%:b3'", noon)
	e.f.bills = []fakeBill{newBill("b2"), newBill("b3", func(b *fakeBill) { b.DueDate = new("2026-12-01") })}
	e.ran(user, map[string]int64{"tasksArchived": 1, "tasksUpdated": 0})
	tasks := e.tasks()
	if len(tasks) != 3 || tasks[0].ArchivedAt == nil || tasks[1].ArchivedAt != nil {
		t.Errorf("%+v", tasks)
	}
	if due := e.task(tasks[2].ID).Trigger.DueDate; *due != "2026-10-01" {
		t.Error(*due)
	}

	// Without the whole list of open bills nothing is archived.
	e.f.bills = nil
	e.f.fail("/bills", "", 401, 1)
	e.failed(user, "unauthorized")
	if e.tasks()[1].ArchivedAt != nil {
		t.Error("archived")
	}
}

func TestSyncFailingBillsLeaveTheRest(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billsOn())
	e.f.scopes = []string{"transactions:read", "links:write", "categories:read"}
	e.f.transactions = []fakeTx{newTx("t1")}
	e.failed(user, "forbidden")
	e.refs(user, "", "tx:t1")
	conn := e.connection(user)
	e.same("health", []any{conn.Status, conn.LastError, conn.ConsecutiveFailures}, []any{"error", "forbidden", 1})
}

func billCosts(more ...any) map[string]any {
	return with(append([]any{"billCostCategory", "utilities"}, more...)...)
}

func paying(bill string, amount int64) func(*fakeTx) {
	return func(x *fakeTx) {
		utilities(x)
		x.Amount, x.BillIDs = -amount, []string{bill}
	}
}

func TestSyncPaidBills(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billCosts())
	e.f.bills = []fakeBill{
		paidBill("b1", func(b *fakeBill) {
			b.CreditorName, b.InvoiceNumber, b.UpdatedAt = new("Beispiel Energie AG"), new("E-55"), "2026-04-21T10:00:00.000Z"
		}),
		newBill("b2"),
		newBill("b3", func(b *fakeBill) { b.Kind, b.Status, b.Amount = "credit_note", "paid", new(int64(1000)) }),
		// Paid before the start date.
		paidBill("b4", func(b *fakeBill) { b.LastPaymentDate = new("2025-12-31") }),
	}
	e.ran(user, map[string]int64{"suggestions": 1})
	e.refs(user, "cost", "bill:b1")
	p := e.payload(e.offer(user, "bill:b1"))
	e.same("offer", []any{p["source"], p["date"], p["amountMinor"], p["title"], p["payee"], p["category"]},
		[]any{"finance_bill", "2026-04-20", 33000, "Beispiel Energie AG: E-55", "Beispiel Energie AG", "utilities"})
	// Not twice, and only what changed is read again.
	e.f.forget()
	e.ran(user, map[string]int64{"suggestions": 0})
	e.same("since", e.queries("/bills", "updatedSince"), []string{"2026-09-20T08:15:00.000Z"})
	entry := e.entry(e.accept(user, e.offer(user, "bill:b1")).ID)
	e.same("booked", []any{entry.Source, entry.ProviderRef}, []any{"finance_bill", "bill:b1"})

	// Without a category for them paid invoices are not read.
	e.connect(user, with())
	e.f.forget()
	e.ran(user, nil)
	if len(e.f.to("/bills", "GET")) != 0 {
		t.Error(e.f.to("/bills", "GET"))
	}
}

func TestSyncBooksAPaymentOnce(t *testing.T) {
	// The transaction that pays the invoice is offered, not the invoice; also when it shows up later.
	e := newEnv(t)
	user := e.setup(billCosts())
	e.f.bills = []fakeBill{paidBill("b1")}
	e.f.transactions = []fakeTx{newTx("t1", paying("b1", 33000))}
	e.ran(user, map[string]int64{"suggestions": 1})
	e.refs(user, "cost", "tx:t1")

	e = newEnv(t)
	user = e.setup(billCosts())
	e.f.bills = []fakeBill{paidBill("b1")}
	e.ran(user, nil)
	e.refs(user, "cost", "bill:b1")
	e.f.transactions = []fakeTx{newTx("t1", paying("b1", 33000))}
	e.ran(user, nil)
	e.refs(user, "cost", "tx:t1")
	if n := e.count("finance_suggestions"); n != 1 {
		t.Error(n)
	}

	// A decision taken on the invoice stands for the payment too.
	for _, decide := range []func(*env, string, row.FinanceSuggestion){
		func(e *env, user string, s row.FinanceSuggestion) { e.accept(user, s) },
		(*env).dismiss,
	} {
		e = newEnv(t)
		user = e.setup(billCosts())
		e.f.bills = []fakeBill{paidBill("b1")}
		e.ran(user, nil)
		decide(e, user, e.offer(user, "bill:b1"))
		e.f.transactions = []fakeTx{newTx("t1", paying("b1", 33000))}
		e.ran(user, map[string]int64{"skipped": 1, "suggestions": 0})
		e.refs(user, "")
		if n := len(e.entries()); n > 1 {
			t.Error(n)
		}
	}
}

// booked is a transaction offered and accepted; it answers the person and the entry.
func booked(t *testing.T) (*env, string, string) {
	e := newEnv(t)
	user := e.setup(with())
	e.f.transactions = []fakeTx{newTx("t1", func(x *fakeTx) { x.Description = new("Pumpe ersetzt") })}
	e.ran(user, nil)
	return e, user, e.accept(user, e.offer(user, "tx:t1")).ID
}

func (e *env) update(id string, body map[string]any) {
	e.t.Helper()
	patch := parse[contract.UpdateCostRequest](e, contract.OpCostsUpdate.Meta.Body, body)
	if _, err := core.UpdateCost(e.c, id, patch, nil); err != nil {
		e.t.Fatal(err)
	}
}

func TestLinksAreWrittenAndKeptCurrent(t *testing.T) {
	e, user, cost := booked(t)
	before := e.entry(cost).UpdatedAt
	e.c.Now += 60_000
	e.ran(user, map[string]int64{"linksWritten": 1})
	links := e.f.written()
	if len(links) != 1 {
		t.Fatal(links)
	}
	e.same("link", []any{links[0].EntityType, links[0].EntityID, links[0].Source, links[0].Label, links[0].URL},
		[]any{"transaction", "t1", "hauswart", "Pumpe ersetzt", origin + "/costs/" + cost})
	entry := e.entry(cost)
	// Writing the link does not look like an edit.
	if entry.LinkSyncedAt == nil || entry.ProviderLinkID == nil || *entry.ProviderLinkID != links[0].ID || entry.UpdatedAt != before {
		t.Errorf("%+v", entry)
	}
	e.f.forget()
	e.ran(user, map[string]int64{"linksWritten": 0})
	if len(e.f.to("/transactions/t1/links", "POST")) != 0 {
		t.Error("written again")
	}

	// The asset's name is part of the label, and a changed label refreshes the same link.
	asset, err := core.CreateAsset(e.c, parse[contract.CreateAssetRequest](e, contract.CreateAssetRequestSchema,
		map[string]any{"kind": "device", "name": "Geschirrspüler"}))
	e.update(cost, map[string]any{"assetId": must(t, asset, err).ID, "title": "Pumpe neu"})
	if e.entry(cost).LinkSyncedAt != nil {
		t.Error("still current")
	}
	e.ran(user, map[string]int64{"linksWritten": 1})
	if links := e.f.written(); len(links) != 1 || links[0].Label != "Pumpe neu (Geschirrspüler)" {
		t.Error(links)
	}
	// A change that does not show in the link needs no call.
	e.update(cost, map[string]any{"notes": "Beleg im Ordner"})
	e.f.forget()
	e.ran(user, nil)
	if len(e.f.to("/transactions/t1/links", "POST")) != 0 {
		t.Error("written again")
	}

	// Deleting the cost removes the link.
	if err := core.DeleteCost(e.c, cost); err != nil {
		t.Fatal(err)
	}
	if e.count("cost_link_removals") != 1 {
		t.Fatal("not queued")
	}
	e.ran(user, map[string]int64{"linksRemoved": 1})
	if len(e.f.written()) != 0 || e.count("cost_link_removals") != 0 || len(e.f.to("/links/", "DELETE")) != 1 {
		t.Error(e.f.written())
	}
}

func TestLinkOfABillAndOfADeletedCost(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billCosts())
	e.f.bills = []fakeBill{paidBill("b1")}
	e.ran(user, nil)
	cost := e.accept(user, e.offer(user, "bill:b1")).ID
	e.ran(user, map[string]int64{"linksWritten": 1})
	if links := e.f.written(); len(links) != 1 || links[0].EntityType != "bill" || links[0].EntityID != "b1" || links[0].URL != origin+"/costs/"+cost {
		t.Error(links)
	}

	e, user, gone := booked(t)
	if err := core.DeleteCost(e.c, gone); err != nil {
		t.Fatal(err)
	}
	e.ran(user, nil)
	if len(e.f.written()) != 0 || len(e.f.to("/transactions/t1/links", "POST")) != 0 {
		t.Error(e.f.written())
	}
}

func TestLinkFailures(t *testing.T) {
	e, user, cost := booked(t)
	e.f.fail("/transactions/t1/links", "POST", 500, 1)
	result := e.failed(user, "server")
	if result.Stats["linksFailed"] != 1 || e.entry(cost).LinkSyncedAt != nil || len(e.f.written()) != 0 {
		t.Error(result.Stats)
	}
	conn := e.connection(user)
	e.same("health", []any{conn.Status, conn.LastError}, []any{"error", "server"})
	e.ran(user, map[string]int64{"linksWritten": 1})
	conn = e.connection(user)
	e.same("health", []any{conn.Status, conn.ConsecutiveFailures}, []any{"ok", 0})

	// The removal of a link is retried too; one Kept does not have any more counts as removed.
	if err := core.DeleteCost(e.c, cost); err != nil {
		t.Fatal(err)
	}
	e.f.fail("/links/", "DELETE", 500, 1)
	e.failed(user, "server")
	if len(e.f.written()) != 1 || e.count("cost_link_removals") != 1 {
		t.Error(e.f.written())
	}
	e.f.set(func() { e.f.links = nil })
	e.ran(user, map[string]int64{"linksRemoved": 1})
	if e.count("cost_link_removals") != 0 {
		t.Error("still queued")
	}
}

func TestLinkGivesUpOrWaits(t *testing.T) {
	// An item Kept does not know is not retried forever.
	e, user, cost := booked(t)
	e.f.transactions = nil
	if result := e.run(user); result.Stats["linksFailed"] != 1 || e.entry(cost).LinkSyncedAt == nil {
		t.Error(result.Stats)
	}
	e.f.forget()
	e.ran(user, nil)
	if len(e.f.to("/transactions/t1/links", "POST")) != 0 {
		t.Error("tried again")
	}

	// Without the app's address the entry waits.
	e, user, cost = booked(t)
	t.Setenv("ORIGIN", "")
	e.ran(user, map[string]int64{"linksWritten": 0})
	if len(e.f.to("/transactions/t1/links", "")) != 0 || e.entry(cost).LinkSyncedAt != nil {
		t.Error("written")
	}
	t.Setenv("ORIGIN", origin)
	e.ran(user, map[string]int64{"linksWritten": 1})

	// A missing permission is reported.
	e, user, cost = booked(t)
	e.f.scopes = []string{"transactions:read", "bills:read", "categories:read"}
	e.failed(user, "forbidden")
	if e.entry(cost).LinkSyncedAt != nil {
		t.Error("marked")
	}
}

// A cost edited while its link is being written gets it again.
func TestLinkOfAnEditedCost(t *testing.T) {
	e, user, cost := booked(t)
	// The write is held until the edit is done.
	hold, release := make(chan struct{}), make(chan struct{})
	inner := e.f.Config.Handler
	e.f.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && hold != nil {
			close(hold)
			hold = nil
			<-release
		}
		inner.ServeHTTP(w, r)
	})
	held := hold
	done := make(chan core.FinanceSyncResult)
	conn := e.connection(user)
	go func() {
		result, err := syncConnection(context.Background(), e.c.Fork(), conn)
		if err != nil {
			t.Error(err)
		}
		done <- result
	}()
	<-held
	e.c.Now += 1000
	e.update(cost, map[string]any{"title": "Anders"})
	close(release)
	<-done
	e.ran(user, nil)
	if links := e.f.written(); len(links) != 1 || links[0].Label != "Anders" {
		t.Error(links)
	}
}

func (e *env) byHand(userID string, more map[string]any) string {
	e.t.Helper()
	body := map[string]any{"title": "Pumpe", "amountMinor": 5000, "category": "repair", "date": "2026-05-13",
		"paidByUserId": userID, "splitMode": "none"}
	maps.Copy(body, more)
	out, err := core.CreateCost(e.c, core.NewCost{
		CreateCostRequest: parse[contract.CreateCostRequest](e, contract.CreateCostRequestSchema, body), CreatedBy: &userID})
	return must(e.t, out, err).ID
}

func pump(change ...func(*fakeTx)) fakeTx {
	return newTx("t1", append([]func(*fakeTx){func(x *fakeTx) {
		x.Description, x.CounterpartyName, x.BookingDate = new("Pumpe ersetzt"), new("Muster AG"), "2026-05-12"
	}}, change...)...)
}

func later(x *fakeTx) { x.UpdatedAt = "2026-09-30T10:00:00.000Z" }

func TestLinkSuggestions(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with())
	entry := e.byHand(user, nil)
	e.f.transactions = []fakeTx{pump(), newTx("t2", func(x *fakeTx) { x.Amount = -777 })}
	e.ran(user, map[string]int64{"suggestions": 1, "linkSuggestions": 1, "autoAccepted": 0})
	e.refs(user, "cost", "tx:t2")
	e.refs(user, "link", "tx:t1")
	link := e.payload(e.offer(user, "tx:t1"))
	transaction := link["transaction"].(map[string]any)
	e.same("link", []any{link["entryId"], transaction["amountMinor"], transaction["title"]}, []any{entry, 5000, "Pumpe ersetzt"})
	e.ran(user, map[string]int64{"suggestions": 0, "linkSuggestions": 0})

	accepted := e.accept(user, e.offer(user, "tx:t1"))
	e.same("accepted", []any{accepted.Type, accepted.ID}, []any{"cost", entry})
	e.ran(user, map[string]int64{"linksWritten": 1, "suggestions": 0, "linkSuggestions": 0})
	if links := e.f.written(); len(links) != 1 || links[0].EntityType != "transaction" || links[0].Label != "Pumpe" || links[0].URL != origin+"/costs/"+entry {
		t.Error(links)
	}
	// The changed transaction is not offered a second time.
	e.f.transactions = []fakeTx{pump(later)}
	e.ran(user, nil)
	e.refs(user, "", "tx:t2")
	if n := len(e.entries()); n != 1 {
		t.Error(n)
	}
}

func TestLinkSuggestionsDecide(t *testing.T) {
	// Also in an automatic category the person decides.
	e := newEnv(t)
	user := e.setup(with("autoAcceptCategoryIds", []string{"cat-repair"}))
	e.byHand(user, nil)
	e.f.transactions = []fakeTx{pump(), newTx("t2", func(x *fakeTx) { x.Amount = -777 })}
	e.ran(user, map[string]int64{"linkSuggestions": 1, "autoAccepted": 1, "suggestions": 0})
	e.refs(user, "", "tx:t1")
	if entries := e.entries(); len(entries) != 2 || entries[0].ProviderRef != nil || *entries[1].ProviderRef != "tx:t2" {
		t.Errorf("%+v", entries)
	}

	// Dismissing a link offers the transaction as a cost, and it stays with that.
	e = newEnv(t)
	user = e.setup(with())
	e.byHand(user, nil)
	e.f.transactions = []fakeTx{pump()}
	e.ran(user, nil)
	e.dismiss(user, e.offer(user, "tx:t1"))
	e.refs(user, "cost", "tx:t1")
	e.f.transactions = []fakeTx{pump(later)}
	e.ran(user, map[string]int64{"linkSuggestions": 0, "suggestions": 0})
	e.refs(user, "link")
	e.refs(user, "cost", "tx:t1")

	// Somebody else's entry is no match.
	e = newEnv(t)
	user = e.setup(with())
	e.byHand(user, map[string]any{"paidByUserId": e.user("Ben", "member")})
	e.f.transactions = []fakeTx{pump()}
	e.ran(user, nil)
	e.refs(user, "link")
	e.refs(user, "cost", "tx:t1")
}

func TestLinkSuggestionsOfBills(t *testing.T) {
	electricity := map[string]any{"title": "Rechnung Strom", "payee": "Beispiel Energie AG", "amountMinor": 33000,
		"category": "utilities", "date": "2026-04-21"}
	start := func() (*env, string, string) {
		e := newEnv(t)
		user := e.setup(billCosts())
		entry := e.byHand(user, electricity)
		e.f.bills = []fakeBill{paidBill("b1", func(b *fakeBill) { b.CreditorName, b.InvoiceNumber = new("Beispiel Energie AG"), new("E-55") })}
		e.ran(user, map[string]int64{"linkSuggestions": 1, "suggestions": 0})
		e.refs(user, "link", "bill:b1")
		return e, user, entry
	}
	payment := newTx("t1", paying("b1", 33000), func(x *fakeTx) {
		x.CounterpartyName, x.BookingDate, x.UpdatedAt = new("Beispiel Energie AG"), "2026-04-20", "2026-09-21T10:00:00.000Z"
	})

	e, user, entry := start()
	e.accept(user, e.offer(user, "bill:b1"))
	e.ran(user, map[string]int64{"linksWritten": 1})
	if links := e.f.written(); len(links) != 1 || links[0].EntityType != "bill" || links[0].URL != origin+"/costs/"+entry {
		t.Error(links)
	}
	// The transaction that pays the linked invoice arrives dismissed.
	e.f.transactions = []fakeTx{payment}
	e.ran(user, map[string]int64{"suggestions": 0, "linkSuggestions": 0, "skipped": 1})
	e.refs(user, "")
	if n := len(e.entries()); n != 1 {
		t.Error(n)
	}

	// A waiting link of the invoice gives way to the transaction, which is linked instead.
	e, user, entry = start()
	e.f.transactions = []fakeTx{payment}
	e.ran(user, nil)
	e.refs(user, "link", "tx:t1")
	e.same("entry", e.payload(e.offer(user, "tx:t1"))["entryId"], entry)
}

func TestSyncHealth(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with())
	e.f.transactions = []fakeTx{newTx("t1", func(x *fakeTx) { x.UpdatedAt = "2026-05-01T10:00:00.000Z" })}
	token := func(value string) {
		e.connect(user, with(), func(in *contract.SaveIntegrationRequest) { in.Token = new(value) })
	}
	token("kept_wrong-token")
	if result := e.failed(user, "unauthorized"); strings.Contains(result.Error.Message, "kept_wrong-token") {
		t.Error(result.Error.Message)
	}
	conn := e.connection(user)
	e.same("health", []any{conn.Status, conn.LastError, conn.ConsecutiveFailures}, []any{"error", "unauthorized", 1})
	token(e.f.token)
	// A failed read leaves no cursor behind.
	e.f.fail("/transactions", "", 401, 1)
	e.failed(user, "unauthorized")
	e.same("cursor", e.cursor(), nil)
	e.ran(user, map[string]int64{"suggestions": 1})
	conn = e.connection(user)
	e.same("health", []any{conn.Status, conn.LastError, conn.ConsecutiveFailures}, []any{"ok", nil, 0})

	// A malformed answer is named, and none of it kept.
	e.f.reply("/transactions", injection{status: 200, body: `{"items":[{"id":"t9"}],"nextCursor":null}`})
	e.failed(user, "invalid_response")
	e.refs(user, "", "tx:t1")

	// An unreadable token needs no call.
	e.exec("UPDATE connections SET token_enc = 'garbage'")
	e.f.forget()
	e.failed(user, "token_unreadable")
	if len(e.f.to("", "")) != 0 {
		t.Error(e.f.to("", ""))
	}
}

func TestSyncIsSharedWhileItRuns(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with())
	e.f.transactions = []fakeTx{newTx("t1")}
	e.f.delay = 50 * time.Millisecond
	conn := e.connection(user)
	var running sync.WaitGroup
	for range 3 {
		c := e.c.Fork()
		running.Go(func() {
			result, err := syncConnection(context.Background(), c, conn)
			if err != nil || !result.OK || result.Stats["suggestions"] != 1 {
				t.Error(result, err)
			}
		})
	}
	running.Wait()
	// One read per mapped category, not per caller.
	if n := len(e.f.to("/transactions", "GET")); n != 2 {
		t.Error(n)
	}
}

func TestSyncKeepsPeopleApart(t *testing.T) {
	e := newEnv(t)
	anna := e.setup(billsOn())
	e.f.transactions = []fakeTx{newTx("t1", func(x *fakeTx) { x.Description = new("Annas Reparatur") })}
	e.f.bills = []fakeBill{newBill("b1", func(b *fakeBill) { b.InvoiceNumber = new("A-1") })}
	e.ran(anna, nil)
	// Ben connects to another account that happens to use the same ids.
	ben := e.user("Ben", "member")
	e.connect(ben, billsOn())
	if status := e.connection(ben).Status; status != "unknown" {
		t.Error(status)
	}
	e.f.transactions = []fakeTx{newTx("t1", func(x *fakeTx) { x.Description = new("Bens Reparatur") })}
	e.f.bills = []fakeBill{newBill("b1", func(b *fakeBill) { b.InvoiceNumber = new("B-1") })}
	e.ran(ben, nil)

	titles := map[string]string{}
	for _, user := range []string{anna, ben} {
		for _, s := range e.pending(user, "") {
			titles[user] += e.payload(s)["title"].(string)
		}
	}
	e.same("offers", titles, map[string]string{anna: "Annas Reparatur", ben: "Bens Reparatur"})
	assignees := map[string]string{}
	for _, task := range e.tasks() {
		_, number, _ := strings.Cut(task.Title, ": ")
		assignees[number] = *task.AssigneeUserID
	}
	e.same("tasks", assignees, map[string]string{"A-1": anna, "B-1": ben})
	e.accept(ben, e.offer(ben, "tx:t1"))
	e.refs(anna, "", "tx:t1")
	e.ran(ben, nil)
	if links := e.f.written(); len(links) != 1 || links[0].Label != "Bens Reparatur" || e.count("finance_sync_state") != 2 {
		t.Error(links)
	}
}
