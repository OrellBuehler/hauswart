package kept

import (
	"context"
	"encoding/json/v2"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/jobs"
	"github.com/orellbuehler/hauswart/internal/netguard"
)

// as is the context of a request of this person.
func (e *env) as(userID string, scopes ...string) *app.Ctx {
	c := *e.c
	c.User, c.Principal = &app.User{ID: userID}, &app.Principal{Scopes: scopes}
	return &c
}

func (e *env) archive(book string) {
	e.t.Helper()
	if _, err := core.UpdateCostBook(e.c, book, contract.UpdateCostBookRequest{Archived: new(true)}); err != nil {
		e.t.Fatal(err)
	}
}

// offered is the book of every waiting cost offer.
func (e *env) offered(userID string) map[string]any {
	e.t.Helper()
	out := map[string]any{}
	for _, s := range e.pending(userID, "cost") {
		out[s.ProviderRef] = e.payload(s)["bookId"]
	}
	return out
}

func TestBooksOfOffers(t *testing.T) {
	e := newEnv(t)
	flat, household, car := e.book("Wohnung"), e.book("Haushalt"), e.book("Auto")
	user := e.setup(with("categoryBookMap", map[string]any{"cat-repair": household}, "defaultBookId", car))
	e.f.transactions = []fakeTx{newTx("t1"), newTx("t2", utilities)}
	e.ran(user, nil)
	e.same("books", e.offered(user), map[string]any{"tx:t1": household, "tx:t2": car})

	// Without settings none; the default book takes it when accepted.
	e.connect(user, with())
	e.ran(user, nil)
	e.same("books", e.offered(user), map[string]any{"tx:t1": nil, "tx:t2": nil})
	if entry := e.entry(e.accept(user, e.offer(user, "tx:t1")).ID); entry.BookID != flat {
		t.Error(entry.BookID)
	}

	// A book that was deleted or archived counts as none.
	e.connect(user, with("categoryBookMap", map[string]any{"cat-repair": car}, "defaultBookId", household))
	e.archive(car)
	e.ran(user, nil)
	e.same("books", e.offered(user), map[string]any{"tx:t2": household})
	e.archive(household)
	later := func(x *fakeTx) { x.UpdatedAt = "2026-09-30T10:00:00.000Z" }
	e.f.transactions = []fakeTx{newTx("t2", utilities, later)}
	e.ran(user, nil)
	e.same("books", e.offered(user), map[string]any{"tx:t2": nil})
	// Archived after the offer: not used when accepting without a book.
	e.exec("UPDATE finance_suggestions SET payload_json = json_set(payload_json, '$.bookId', ?) WHERE provider_ref = 'tx:t2'", car)
	if entry := e.entry(e.accept(user, e.offer(user, "tx:t2")).ID); entry.BookID != flat {
		t.Error(entry.BookID)
	}
}

func TestChangedBooksAreReadAgain(t *testing.T) {
	const old, recent = "2026-02-01T10:00:00.000Z", "2026-09-01T10:00:00.000Z"
	e := newEnv(t)
	flat, household, car := e.book("Wohnung"), e.book("Haushalt"), e.book("Auto")
	books := func(byCategory map[string]any) map[string]any { return with("categoryBookMap", byCategory) }
	user := e.setup(books(map[string]any{"cat-repair": household}))
	at := func(updated string) func(*fakeTx) { return func(x *fakeTx) { x.UpdatedAt = updated } }
	e.f.transactions = []fakeTx{newTx("t-old", at(old)), newTx("t-recent", at(recent)), newTx("t-dismissed", at(old)),
		newTx("t-accepted", at(old))}
	e.ran(user, nil)
	e.dismiss(user, e.offer(user, "tx:t-dismissed"))
	accepted := e.accept(user, e.offer(user, "tx:t-accepted"))
	since := func(want string) {
		t.Helper()
		reads := e.queries("/transactions", "updatedSince")
		if len(reads) == 0 || slices.ContainsFunc(reads, func(got string) bool { return got != want }) {
			t.Error("read since", reads, "want", want)
		}
		e.f.forget()
	}

	// Nothing changed in Kept, yet all is read again: waiting offers take the new book, decided ones stay.
	e.connect(user, books(map[string]any{"cat-repair": car}))
	e.f.forget()
	e.ran(user, nil)
	since("")
	e.same("waiting", e.offered(user), map[string]any{"tx:t-old": car, "tx:t-recent": car})
	for _, ref := range []string{"tx:t-dismissed", "tx:t-accepted"} {
		e.same(ref, e.payload(e.offer(user, ref))["bookId"], household)
	}
	e.same("booked", e.entry(accepted.ID).BookID, household)
	e.ran(user, nil)
	since(recent)

	// Neither the order of the entries nor the book of a category that is not read counts.
	e.connect(user, books(map[string]any{"cat-unmapped": flat, "cat-repair": car}))
	e.ran(user, nil)
	since(recent)

	e.connect(user, with("defaultBookId", household))
	e.ran(user, nil)
	since("")
	e.same("default book", e.offered(user), map[string]any{"tx:t-old": household, "tx:t-recent": household})
}

func TestBookedIntoBooks(t *testing.T) {
	for _, tc := range []struct {
		name     string
		category map[string]string
		fallback string
		archive  string
		books    map[string]string
		splits   map[string]string
	}{
		{name: "the book of the category, else where entries without one go", category: map[string]string{"cat-repair": "Haushalt"},
			books: map[string]string{"tx:t1": "Haushalt", "tx:t2": "Wohnung"}, splits: map[string]string{"tx:t1": "equal", "tx:t2": "ownership"}},
		{name: "the default book of the connection", fallback: "Auto",
			books: map[string]string{"tx:t1": "Auto", "tx:t2": "Auto"}, splits: map[string]string{"tx:t1": "equal", "tx:t2": "equal"}},
		{name: "an archived book", category: map[string]string{"cat-repair": "Auto"}, archive: "Auto",
			books: map[string]string{"tx:t1": "Wohnung", "tx:t2": "Wohnung"}, splits: map[string]string{"tx:t1": "ownership", "tx:t2": "ownership"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			byCategory := map[string]any{}
			for category, book := range tc.category {
				byCategory[category] = e.book(book)
			}
			settings := with("autoAcceptCategoryIds", []string{"cat-repair", "cat-utilities"}, "categoryBookMap", byCategory)
			if tc.fallback != "" {
				settings["defaultBookId"] = e.book(tc.fallback)
			}
			user := e.setup(settings)
			if tc.archive != "" {
				e.archive(e.book(tc.archive))
			}
			e.f.transactions = []fakeTx{newTx("t1"), newTx("t2", utilities)}
			e.ran(user, map[string]int64{"autoAccepted": 2})
			for _, entry := range e.entries() {
				ref := *entry.ProviderRef
				e.same(ref, []any{entry.BookID, entry.SplitMode}, []any{e.book(tc.books[ref]), tc.splits[ref]})
			}
		})
	}
}

func TestBooksOfPaidInvoices(t *testing.T) {
	e := newEnv(t)
	flat, household, car := e.book("Wohnung"), e.book("Haushalt"), e.book("Auto")
	settings := func(fallback, ofRepair string) map[string]any {
		return billCosts("defaultBookId", fallback, "categoryBookMap", map[string]any{"cat-repair": ofRepair})
	}
	user := e.setup(settings(household, car))
	e.f.bills = []fakeBill{paidBill("b1", func(b *fakeBill) { b.UpdatedAt = "2026-04-21T08:00:00.000Z" })}
	e.ran(user, nil)
	e.same("book", e.offered(user), map[string]any{"bill:b1": household})
	paid := func() (since []string) {
		for _, r := range e.f.to("/bills", "GET") {
			since = append(since, r.query.Get("updatedSince"))
		}
		e.f.forget()
		return since
	}
	// Invoices have no category of their own, so the book of a category does not concern them.
	e.connect(user, settings(household, flat))
	e.f.forget()
	e.ran(user, nil)
	e.same("since", paid(), []string{"2026-04-21T08:00:00.000Z"})
	e.connect(user, settings(car, flat))
	e.ran(user, nil)
	e.same("since", paid(), []string{""})
	e.same("book", e.offered(user), map[string]any{"bill:b1": car})
}

func TestValidateSettings(t *testing.T) {
	address, settings, err := validate("https://finance.example.org/", map[string]any{"somethingElse": "dropped"})
	if err != nil || address != "https://finance.example.org" {
		t.Fatal(address, err)
	}
	want := `{"assignBillTasksTo":"owner","autoAcceptCategoryIds":[],"billCreditorFilter":[],"billTasks":false,"categoryBookMap":{},"categoryMap":{},"purchaseCategoryIds":[]}`
	raw, err := json.Marshal(settings, json.Deterministic(true))
	if string(must(t, raw, err)) != want {
		t.Error(string(raw))
	}
	for name, bad := range map[string]map[string]any{
		"an unknown cost category":        {"categoryMap": map[string]any{"c": "luxury"}},
		"auto-accept outside the map":     {"categoryMap": map[string]any{"c": "repair"}, "autoAcceptCategoryIds": []any{"d"}},
		"another assignee than the owner": {"assignBillTasksTo": "everyone"},
		"a bad start date":                {"syncFrom": "yesterday"},
		"a switch that is not a boolean":  {"billTasks": "yes"},
		"an empty creditor":               {"billCreditorFilter": []any{" "}},
	} {
		_, _, err := validate("https://f.example.org", bad)
		if failed, ok := errors.AsType[*core.IntegrationError](err); !ok || failed.Code != "invalid_input" {
			t.Error(name, err)
		}
	}
	if _, _, err := validate("ftp://x", nil); err == nil {
		t.Error("accepted ftp")
	}
}

func (e *env) test(userID string) contract.IntegrationTest {
	e.t.Helper()
	out, err := core.TestIntegration(e.t.Context(), e.as(userID), kind)
	return must(e.t, out, err)
}

func TestConnectionTest(t *testing.T) {
	e := newEnv(t)
	user := e.setup(with())
	out := e.test(user)
	info := *out.Info
	if !out.Ok || info["defaultCurrency"] != "CHF" || info["missingScopes"] != "" || info["categoryRestricted"] != false ||
		info["backLinks"] != true || !strings.Contains(info["scopes"].(string), "transactions:read") {
		t.Errorf("%+v %+v", out, info)
	}
	t.Setenv("ORIGIN", "")
	e.f.scopes, e.f.categoryIDs = []string{"accounts:read", "categories:read"}, []string{"cat-1"}
	out = e.test(user)
	info = *out.Info
	e.same("limited", []any{out.Ok, info["missingScopes"], info["categoryRestricted"], info["backLinks"]},
		[]any{true, "transactions:read,bills:read,links:write", true, false})

	e.connect(user, with(), func(in *contract.SaveIntegrationRequest) { in.Token = new("kept_wrong-token") })
	out = e.test(user)
	raw, err := json.Marshal(out)
	if out.Ok || out.Error.Code != "unauthorized" || strings.Contains(string(must(t, raw, err)), "kept_wrong-token") {
		t.Errorf("%+v", out.Error)
	}
	e.connect(user, with(), func(in *contract.SaveIntegrationRequest) { in.BaseURL = "http://127.0.0.1:1" })
	if out = e.test(user); out.Ok || out.Error.Code != "network" {
		t.Errorf("%+v", out.Error)
	}
}

func TestLoopbackIsForAdministrators(t *testing.T) {
	e := newEnv(t)
	admin, member := e.user("Admin", "admin"), e.user("Member", "member")
	e.connect(admin, with())
	e.connect(member, with())
	netguard.SetTestPolicy(false, nil)
	if out := e.test(member); out.Ok || out.Error.Code != "blocked_host" {
		t.Errorf("%+v", out.Error)
	}
	if n := len(e.f.to("", "")); n != 0 {
		t.Error(n)
	}
	if out := e.test(admin); !out.Ok {
		t.Errorf("%+v", out.Error)
	}
}

func TestPickers(t *testing.T) {
	e := newEnv(t)
	e.f.categories = []fakeCategory{newCategory("cat-b", "Wohnen"), newCategory("cat-a", "Auto")}
	e.f.accounts = []fakeAccount{{account: account{ID: "acc-1", Name: "Alltag", Currency: "CHF", Type: "current"}, UpdatedAt: stamp}}
	user, other := e.setup(with()), e.user("Ben", "member")
	ask := func(userID, operation string) (any, error) {
		return core.QueryIntegration(t.Context(), e.as(userID), kind, operation, nil)
	}
	categories, err := ask(user, "categories")
	e.same("categories", must(t, categories, err), map[string]any{"items": []any{
		map[string]any{"id": "cat-a", "name": "Auto", "parentId": nil, "kind": "expense"},
		map[string]any{"id": "cat-b", "name": "Wohnen", "parentId": nil, "kind": "expense"},
	}})
	accounts, err := ask(user, "accounts")
	e.same("accounts", must(t, accounts, err), map[string]any{"items": []any{
		map[string]any{"id": "acc-1", "name": "Alltag", "currency": "CHF", "type": "current", "archived": false},
	}})

	// Only with one's own connection.
	e.f.forget()
	for _, operation := range []string{"categories", "accounts"} {
		if _, err := ask(other, operation); !app.HasCode(err, contract.ErrorCodeNotFound) {
			t.Error(err)
		}
	}
	if len(e.f.to("", "")) != 0 {
		t.Error(e.f.to("", ""))
	}
	e.f.token = "kept_another-token"
	_, err = ask(user, "categories")
	refused := app.AsError(err)
	if refused == nil || refused.Code != contract.ErrorCodeUpstreamError {
		t.Fatal(err)
	}
	e.same("details", refused.Details, map[string]any{"code": "unauthorized"})
}

func TestSavedSettings(t *testing.T) {
	e := newEnv(t)
	user := e.user("Anna", "member")
	car, household := e.book("Auto"), e.book("Haushalt")
	save := func(settings map[string]any, change ...func(*contract.SaveIntegrationRequest)) (contract.Integration, error) {
		in := contract.SaveIntegrationRequest{BaseURL: e.f.URL, Token: new(e.f.token), Config: settings}
		for _, f := range change {
			f(&in)
		}
		return core.SaveIntegration(t.Context(), e.as(user, "admin"), kind, in)
	}
	refused := func(settings map[string]any, named string) {
		t.Helper()
		_, err := save(settings)
		failed := app.AsError(err)
		if failed == nil || failed.Code != contract.ErrorCodeInvalidRequest {
			t.Fatal(err)
		}
		if raw, err := json.Marshal(failed.Details); !strings.Contains(string(must(t, raw, err)), named) {
			t.Error(string(raw))
		}
	}
	refused(map[string]any{"categoryMap": map[string]any{"c": "luxury"}}, "baseUrl")
	// A cost book that does not exist is an error on the settings.
	for _, settings := range []map[string]any{
		with("categoryBookMap", map[string]any{"cat-repair": "no-such-book"}),
		with("defaultBookId", "no-such-book"),
		with("categoryBookMap", map[string]any{"cat-repair": car}, "defaultBookId", "no-such-book"),
	} {
		refused(settings, `"config":["Cost book no-such-book does not exist. Choose another book, or none."]`)
	}
	if e.count("connections") != 0 {
		t.Fatal("saved")
	}

	// An archived book is fine, and the choice of a category that is not read is dropped.
	e.archive(car)
	saved, err := save(with("categoryBookMap", map[string]any{"cat-repair": car, "cat-utilities": household, "cat-not-read": "no-such-book"},
		"defaultBookId", car, "billTasks", true))
	if err != nil {
		t.Fatal(err)
	}
	e.same("books", saved.Config["categoryBookMap"], map[string]any{"cat-repair": car, "cat-utilities": household})
	if raw, err := json.Marshal(saved); strings.Contains(string(must(t, raw, err)), e.f.token) || saved.Level != "user" || !saved.Available {
		t.Error(string(raw))
	}

	// A save without settings checks nothing, so a connection with a stale book can still be switched off.
	e.exec("UPDATE connections SET config_json = json_set(config_json, '$.defaultBookId', 'gone')")
	off, err := save(nil, func(in *contract.SaveIntegrationRequest) { in.Token, in.Enabled = nil, new(false) })
	if err != nil || off.Enabled {
		t.Fatal(off.Enabled, err)
	}
	refused(with("defaultBookId", "gone"), "gone")

	// Another person sees nothing of it.
	others, err := core.ListIntegrations(e.as(e.user("Ben", "member")))
	for _, one := range must(t, others, err).Items {
		if one.Kind == kind && (one.Configured || len(one.Config) != 0) {
			t.Errorf("%+v", one)
		}
	}
}

func (e *env) sweep() {
	e.t.Helper()
	if err := SweepSync(e.t.Context(), e.c); err != nil {
		e.t.Fatal(err)
	}
}

func TestSweepSyncsEveryEnabledConnection(t *testing.T) {
	e := newEnv(t)
	anna, ben, off, broken := e.setup(with()), e.user("Ben", "member"), e.user("Off", "member"), e.user("Broken", "member")
	e.connect(broken, with())
	e.exec("UPDATE connections SET token_enc = 'garbage' WHERE user_id = ?", broken)
	e.connect(ben, with())
	e.connect(off, with(), func(in *contract.SaveIntegrationRequest) { in.Enabled = new(false) })
	e.f.transactions = []fakeTx{newTx("t1")}
	e.sweep()
	e.refs(anna, "", "tx:t1")
	e.refs(ben, "", "tx:t1")
	e.refs(off, "")
	// One that fails does not stop the others.
	conn := e.connection(broken)
	e.same("broken", []any{conn.Status, conn.LastError}, []any{"error", "token_unreadable"})
	if e.connection(anna).Status != "ok" {
		t.Error("not recorded")
	}
}

func TestSweepBacksOff(t *testing.T) {
	e := newEnv(t)
	user := e.user("Anna", "member")
	e.connect(user, with(), func(in *contract.SaveIntegrationRequest) { in.Token = new("kept_wrong-token") })
	failures := func(after time.Duration, want int64) {
		t.Helper()
		e.c.Now += after.Milliseconds()
		e.sweep()
		if got := e.connection(user).ConsecutiveFailures; got != want {
			t.Errorf("after %v: %d failures, want %d", after, got, want)
		}
	}
	failures(0, 1)
	failures(30*time.Second, 1)
	failures(31*time.Second, 2)
	failures(90*time.Second, 2)
	failures(31*time.Second, 3)
	// Saving the settings tries at once.
	e.connect(user, with())
	failures(0, 0)
}

func TestSweepArchivesLongSettledTasks(t *testing.T) {
	e := newEnv(t)
	user := e.setup(billsOn())
	e.f.bills = []fakeBill{newBill("b1")}
	e.sweep()
	e.f.bills = []fakeBill{newBill("b1", func(b *fakeBill) { b.Status = "cancelled" })}
	e.sweep()
	// Rows are stamped with the real time.
	e.c.Now = time.Now().UnixMilli() + 91*day
	e.sweep()
	if tasks := e.tasks(); len(tasks) != 1 || tasks[0].ArchivedAt == nil || e.connection(user).Status != "ok" {
		t.Errorf("%+v", tasks)
	}
}

// The jobs sync at once when a connection is saved, and write the link of a booked cost without a full sync.
func TestJobs(t *testing.T) {
	e := newEnv(t)
	before := db.SetCurrent(e.data)
	ctx, cancel := context.WithCancel(t.Context())
	wait := jobs.Start(ctx, Jobs...)
	defer func() {
		cancel()
		wait()
		db.SetCurrent(before)
	}()
	until := func(done func() bool) {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); !done(); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("timed out")
			}
		}
	}
	e.f.transactions = []fakeTx{newTx("t1")}
	// The jobs run with the real time, and without a start only this year's transactions are read.
	user := e.setup(with("syncFrom", "2026-01-01"))
	until(func() bool { return len(e.pending(user, "")) == 1 && e.connection(user).Status == "ok" })
	e.f.forget()
	e.accept(user, e.offer(user, "tx:t1"))
	until(func() bool { return len(e.f.written()) == 1 })
	if reads := e.f.to("/transactions", "GET"); len(reads) != 0 {
		t.Error(reads)
	}
}

func TestRegisterIsRemovable(t *testing.T) {
	e := newEnv(t)
	remove := Register()
	if adapter, ok := core.Integrations.Get(kind); !ok || !slices.Equal(adapter.Capabilities, []string{"categories", "accounts"}) {
		t.Fatal(adapter, ok)
	}
	if !slices.Equal(core.FinanceProviders.Names(), []string{kind}) {
		t.Fatal(core.FinanceProviders.Names())
	}
	remove()
	if _, ok := core.Integrations.Get(kind); ok || len(core.FinanceProviders.Names()) != 0 {
		t.Error("still there")
	}
	if _, err := core.SyncFinance(t.Context(), e.as(e.user("Anna", "member"))); !app.HasCode(err, contract.ErrorCodeNotFound) {
		t.Error(err)
	}
}
