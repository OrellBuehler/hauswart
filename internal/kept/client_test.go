package kept

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// testClient is a client of the fake that notes its waits instead of sleeping.
func testClient(t *testing.T, f *fake) (*client, *[]time.Duration) {
	t.Helper()
	netguard.SetTestPolicy(true, nil)
	t.Cleanup(func() { netguard.SetTestPolicy(false, nil) })
	k, err := newClient(core.ResolvedConnection{BaseURL: f.URL + f.prefix, Token: f.token})
	if err != nil {
		t.Fatal(err)
	}
	waits := &[]time.Duration{}
	k.sleep = func(_ context.Context, d time.Duration) error {
		*waits = append(*waits, d)
		return nil
	}
	return k, waits
}

func code(err error) string {
	if f, ok := errors.AsType[*failure](err); ok {
		return f.code
	}
	return fmt.Sprint(err)
}

func TestClientConstruction(t *testing.T) {
	for _, token := range []string{"", "kept_a b", "kept_a\nb", strings.Repeat("x", 4097)} {
		if _, err := newClient(core.ResolvedConnection{BaseURL: "https://kept.example.org", Token: token}); code(err) != "unauthorized" {
			t.Errorf("token %q: %v", token, err)
		}
	}
	if _, err := newClient(core.ResolvedConnection{BaseURL: "ftp://kept.example.org", Token: "kept_a"}); code(err) != "invalid_url" {
		t.Error(err)
	}
}

func TestClientMe(t *testing.T) {
	f := newFake(t)
	f.prefix, f.scopes, f.categoryIDs = "/kept", []string{"bills:read"}, []string{"cat-a"}
	k, _ := testClient(t, f)
	who, err := k.me(t.Context())
	if err != nil || who.DefaultCurrency != "CHF" || !slices.Equal(who.Token.Scopes, f.scopes) || !slices.Equal(*who.Token.CategoryIDs, f.categoryIDs) {
		t.Fatalf("%+v %v", who, err)
	}
	sent := f.to("/me", "GET")[0].header
	if sent.Get("Authorization") != "Bearer kept_test-token" || sent.Get("Accept") != "application/json" {
		t.Fatal(sent)
	}
	f.categoryIDs = nil
	if who, err = k.me(t.Context()); err != nil || who.Token.CategoryIDs != nil {
		t.Fatalf("%+v %v", who, err)
	}
	k.token = "kept_wrong-secret-token-value"
	_, err = k.me(t.Context())
	if code(err) != "unauthorized" || strings.Contains(err.Error(), k.token) {
		t.Fatal(err)
	}
}

func TestClientPages(t *testing.T) {
	f := newFake(t)
	for i := range 450 {
		f.categories = append(f.categories, newCategory(fmt.Sprint("c", i), fmt.Sprintf("Kategorie %03d", i)))
	}
	k, waits := testClient(t, f)
	found := 0
	err := each(t.Context(), k, "/categories", categorySchema, nil, func(category) { found++ })
	if err != nil || found != 450 || len(f.to("/categories", "")) != 5 {
		t.Fatal(found, len(f.to("/categories", "")), err)
	}

	f.bills = []fakeBill{newBill("b1"), newBill("b2"), newBill("b3")}
	list := func() (ids []string, err error) {
		err = each(t.Context(), k, "/bills", billSchema, map[string][]string{"status": {"open"}}, func(b bill) { ids = append(ids, b.ID) })
		return ids, err
	}
	reset := func() {
		f.forget()
		*waits = nil
	}
	for i := range 250 {
		f.bills = append(f.bills, newBill(fmt.Sprint("x", i)))
	}
	reset()
	ids, err := list()
	if err != nil || len(ids) != 253 {
		t.Fatal(len(ids), err)
	}
	for _, r := range f.to("/bills", "GET") {
		if r.query.Get("limit") != "100" || r.query.Get("status") != "open" {
			t.Fatal(r.query)
		}
	}
	if len(f.to("/bills", "")) != 3 {
		t.Fatal(len(f.to("/bills", "")))
	}

	limited := func(after string, times int) {
		f.reply("/bills", injection{status: 429, times: times, header: map[string]string{"Retry-After": after}})
	}
	reset()
	limited("2", 1)
	if _, err := list(); err != nil || !slices.Equal(*waits, []time.Duration{2 * time.Second}) {
		t.Fatal(*waits, err)
	}
	reset()
	limited("3", 3)
	_, err = list()
	var refused *failure
	if !errors.As(err, &refused) || refused.code != "rate_limited" || *refused.retryAfter != 3 || len(f.to("/bills", "")) != 3 ||
		!slices.Equal(*waits, []time.Duration{3 * time.Second, 3 * time.Second}) {
		t.Fatal(err, *waits, len(f.to("/bills", "")))
	}
	// No wait beyond a minute.
	reset()
	limited("600", 1)
	if _, err := list(); code(err) != "rate_limited" || len(*waits) != 0 || len(f.to("/bills", "")) != 1 {
		t.Fatal(err, *waits)
	}
	reset()
	f.fail("/bills", "", 503, 2)
	if _, err := list(); err != nil || !slices.Equal(*waits, []time.Duration{500 * time.Millisecond, time.Second}) {
		t.Fatal(*waits, err)
	}
	reset()
	f.fail("/bills", "", 400, 1)
	_, first := list()
	f.fail("/bills", "", 401, 1)
	_, second := list()
	if code(first) != "bad_request" || code(second) != "unauthorized" || len(*waits) != 0 || len(f.to("/bills", "")) != 2 {
		t.Fatal(first, second, *waits)
	}

	for _, cursors := range [][]string{{"same", "same"}, {"a", "b", "a"}} {
		reset()
		for _, cursor := range cursors {
			f.reply("/bills", injection{status: 200, body: `{"items":[],"nextCursor":"` + cursor + `"}`})
		}
		_, err := list()
		if code(err) != "invalid_response" || !strings.Contains(err.Error(), "does not advance") || len(f.to("/bills", "")) != len(cursors) {
			t.Fatal(cursors, err)
		}
	}

	// A page that cannot be read ends the walk; what came before was handed on.
	f.bills = nil
	for i := range 101 {
		f.bills = append(f.bills, newBill(fmt.Sprint("y", i)))
	}
	seen := 0
	err = each(t.Context(), k, "/bills", billSchema, nil, func(bill) {
		if seen++; seen == 1 {
			f.reply("/bills", injection{status: 200, body: `{"items":[{"id":1}],"nextCursor":null}`})
		}
	})
	if code(err) != "invalid_response" || seen != 100 {
		t.Fatal(seen, err)
	}
}

func TestClientBill(t *testing.T) {
	f := newFake(t)
	f.bills = []fakeBill{newBill("b1"), newBill("a/b?c")}
	k, _ := testClient(t, f)
	b, err := k.bill(t.Context(), "b1")
	if err != nil || b.ID != "b1" || *b.Amount != 12345 {
		t.Fatalf("%+v %v", b, err)
	}
	if _, err := k.bill(t.Context(), "nope"); code(err) != "not_found" {
		t.Fatal(err)
	}
	f.forget()
	if b, err = k.bill(t.Context(), "a/b?c"); err != nil || b.ID != "a/b?c" || f.to("/bills", "")[0].path != "/bills/a%2Fb%3Fc" {
		t.Fatal(b.ID, err, f.to("/bills", ""))
	}
	f.forget()
	for _, id := range []string{"", ".", "..", strings.Repeat("x", 129)} {
		if _, err := k.bill(t.Context(), id); code(err) != "invalid_input" {
			t.Error(id, err)
		}
	}
	if len(f.to("", "")) != 0 {
		t.Fatal("a bad id was sent")
	}
}

func TestClientLinks(t *testing.T) {
	f := newFake(t)
	f.bills, f.transactions = []fakeBill{newBill("b1")}, []fakeTx{newTx("t1")}
	k, _ := testClient(t, f)
	const address = "https://hauswart.example.org/costs/2026"
	write := func(entity, id, label string) (string, error) {
		return k.upsertLink(t.Context(), entity, id, label, address)
	}

	made, err := write("bills", "b1", "  Wohnungskosten 2026 ")
	if err != nil {
		t.Fatal(err)
	}
	again, err := write("bills", "b1", "Neu")
	if links := f.written(); err != nil || again != made || len(links) != 1 || links[0].Label != "Neu" || links[0].Source != "hauswart" {
		t.Fatal(made, again, err, f.written())
	}
	if _, err := write("transactions", "t1", "x"); err != nil || f.written()[1].EntityType != "transaction" {
		t.Fatal(err)
	}
	f.set(func() {
		for i := range 19 {
			f.links = append(f.links, fakeLink{ID: fmt.Sprint("other-", i), EntityType: "bill", EntityID: "b1"})
		}
	})
	if _, err := k.upsertLink(t.Context(), "bills", "b1", "x", "https://hauswart.example.org/other"); code(err) != "conflict" {
		t.Fatal(err)
	}
	if err := k.deleteLink(t.Context(), made); err != nil {
		t.Fatal(err)
	}
	if err := k.deleteLink(t.Context(), made); code(err) != "not_found" {
		t.Fatal(err)
	}
	// Another app's link can be deleted too.
	if err := k.deleteLink(t.Context(), "other-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := write("bills", "nope", "x"); code(err) != "not_found" {
		t.Fatal(err)
	}

	f.forget()
	for _, label := range []string{"   ", strings.Repeat("x", 201), "bad\nlabel", "bad\u202elabel", "a\u200bb"} {
		if _, err := write("bills", "b1", label); code(err) != "invalid_input" {
			t.Errorf("%q: %v", label, err)
		}
	}
	if len(f.to("", "")) != 0 {
		t.Fatal("a bad label was sent")
	}

	for _, answered := range []injection{
		{status: 201, body: `{"id":"l1","entityType":"bill","entityId":"someone-else","source":"x","label":"x","url":"` + address + `","createdAt":"` + stamp + `"}`},
		{status: 202, body: "{}"},
		{status: 200, body: `{"id":"l1","entityType":"bill","entityId":"b1","source":"x","label":"x","url":"javascript:alert(1)","createdAt":"` + stamp + `"}`},
	} {
		f.reply("/links", answered)
		if _, err := write("bills", "b1", "x"); code(err) != "invalid_response" {
			t.Error(answered.body, err)
		}
	}

	f.scopes = []string{"bills:read"}
	if _, err := write("bills", "b1", "x"); code(err) != "forbidden" || !strings.Contains(err.Error(), "POST /bills/{id}/links") {
		t.Fatal(err)
	}
	if err := k.deleteLink(t.Context(), "other-2"); code(err) != "forbidden" {
		t.Fatal(err)
	}
}

func TestClientTransport(t *testing.T) {
	f := newFake(t)
	k, _ := testClient(t, f)
	me := func() error {
		_, err := k.me(t.Context())
		return err
	}
	for status, want := range map[int]string{400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found",
		405: "bad_request", 409: "conflict", 413: "bad_request", 415: "bad_request", 429: "rate_limited", 500: "server",
		502: "server", 503: "server"} {
		f.fail("/me", "", status, 1)
		if err := me(); code(err) != want {
			t.Error(status, err)
		}
	}

	wait := func(after string) *int {
		f.reply("/me", injection{status: 429, header: map[string]string{"Retry-After": after}})
		var refused *failure
		if !errors.As(me(), &refused) {
			t.Fatal("no failure")
		}
		return refused.retryAfter
	}
	if got := wait("42"); *got != 42 {
		t.Error(*got)
	}
	if got := wait(time.Now().Add(30 * time.Second).UTC().Format(http.TimeFormat)); *got < 28 || *got > 31 {
		t.Error(*got)
	}
	if got := wait("soon"); got != nil {
		t.Error(*got)
	}

	f.redirect = true
	f.forget()
	if err := me(); code(err) != "redirect" || len(f.to("", "")) != 1 {
		t.Error(err, f.to("", ""))
	}
	f.redirect = false

	f.set(func() { f.delay = 200 * time.Millisecond })
	k.timeout = 20 * time.Millisecond
	if err := me(); code(err) != "timeout" {
		t.Error(err)
	}
	f.set(func() { f.delay = 0 })
	k.timeout = 5 * time.Second

	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	base := k.base
	k.base = closed.URL
	if err := me(); code(err) != "network" || strings.Contains(err.Error(), "127.0.0.1") {
		t.Error(err)
	}
	k.base = base

	f.reply("/me", injection{status: 200, body: strings.Repeat("x", 6<<20)})
	if err := me(); code(err) != "too_large" {
		t.Error(err)
	}
	f.reply("/me", injection{status: 500, body: `{"message":"TOP-SECRET-BODY"}`})
	if err := me(); strings.Contains(err.Error(), "TOP-SECRET") || strings.Contains(err.Error(), f.token) || strings.Contains(err.Error(), f.URL) {
		t.Error(err)
	}
}

func TestClientShapes(t *testing.T) {
	f := newFake(t)
	k, _ := testClient(t, f)
	bills := func(body string) error {
		f.reply("/bills", injection{status: 200, body: body})
		return each(t.Context(), k, "/bills", billSchema, nil, func(bill) {})
	}
	good := `{"id":"x","kind":"invoice","creditorName":null,"amount":1,"currency":"CHF","issueDate":null,"dueDate":"2026-10-01",` +
		`"invoiceNumber":null,"status":"open","overdue":false,"paidAmount":0,"remainingAmount":1,"lastPaymentDate":null,` +
		`"notes":null,"url":"https://kept.example.org/bills/x","updatedAt":"2026-09-20T08:15:00.000Z"}`
	wrap := func(item string) string { return `{"items":[` + item + `],"nextCursor":null}` }
	if err := bills(wrap(good)); err != nil {
		t.Fatal(err)
	}
	bad := []string{"<html>oops</html>", "", "null", "[]", `{"items":"no","nextCursor":null}`, `{"items":[]}`,
		`{"items":[],"nextCursor":""}`, `{"items":[],"nextCursor":"` + strings.Repeat("x", 513) + `"}`}
	for _, change := range [][2]string{
		{`"amount":1`, `"amount":12.5`}, {`"amount":1`, `"amount":"123"`}, {`"amount":1`, `"amount":-1`},
		{`"currency":"CHF"`, `"currency":"chf"`}, {`"2026-10-01"`, `"2026-02-30"`}, {`"2026-10-01"`, `"01.10.2026"`},
		{`"2026-09-20T08:15:00.000Z"`, `"yesterday"`}, {`"2026-09-20T08:15:00.000Z"`, `"2026-10-01T00:00:00"`},
		{`"open"`, `"mystery"`}, {`"invoice"`, `"receipt"`}, {`"overdue":false`, `"overdue":"no"`},
		{`"paidAmount":0`, `"paidAmount":1.5`}, {`"https://kept.example.org/bills/x"`, `"javascript:alert(1)"`},
		{`"https://kept.example.org/bills/x"`, `"https://user:pw@kept.example.org/"`}, {`"id":"x"`, `"id":""`},
	} {
		bad = append(bad, wrap(strings.Replace(good, change[0], change[1], 1)))
	}
	for _, body := range bad {
		if err := bills(body); code(err) != "invalid_response" {
			t.Error(body, err)
		}
	}
	err := bills(wrap(strings.Replace(good, `"amount":1`, `"amount":"SECRET-AMOUNT"`, 1)))
	if code(err) != "invalid_response" || !strings.Contains(err.Error(), "items.0.amount") || strings.Contains(err.Error(), "SECRET") {
		t.Fatal(err)
	}

	shape := func(part string, item *schema.S, body string) {
		t.Helper()
		f.reply(part, injection{status: 200, body: wrap(body)})
		if err := each(t.Context(), k, part, item, nil, func(struct{}) {}); code(err) != "invalid_response" {
			t.Error(part, body, err)
		}
	}
	tx := `{"id":"x","accountId":"a","bookingDate":"2026-09-20","amount":1,"currency":"CHF","counterpartyName":null,"description":null,` +
		`"categoryId":null,"billIds":"b1","url":"https://kept.example.org/x","updatedAt":"2026-09-20T08:15:00.000Z"}`
	shape("/transactions", transactionSchema, tx)
	shape("/transactions", transactionSchema, strings.NewReplacer(`"b1"`, `[]`, `"2026-09-20",`, `"2026-9-1",`).Replace(tx))
	shape("/categories", categorySchema, `{"id":"x","name":"n","parentId":null,"kind":"other","color":null,"updatedAt":"`+stamp+`"}`)
	shape("/accounts", accountSchema, `{"id":"x","name":"n","currency":"CHF","type":"wallet","archived":false,"updatedAt":"`+stamp+`"}`)
}

func TestRetry(t *testing.T) {
	var waits []time.Duration
	wait := func(_ context.Context, d time.Duration) error {
		waits = append(waits, d)
		return nil
	}
	run := func(failures ...error) (int, error) {
		waits = nil
		calls := 0
		_, err := withRetry(t.Context(), wait, func() (bool, error) {
			calls++
			if calls > len(failures) {
				return true, nil
			}
			return false, failures[calls-1]
		})
		return calls, err
	}
	limited := func(after *int) error { return &failure{code: "rate_limited", retryAfter: after} }
	if calls, err := run(); calls != 1 || err != nil || waits != nil {
		t.Fatal(calls, err, waits)
	}
	if calls, err := run(limited(new(4)), fail("server", "")); calls != 3 || err != nil || !slices.Equal(waits, []time.Duration{4 * time.Second, time.Second}) {
		t.Fatal(calls, err, waits)
	}
	if calls, err := run(limited(nil), limited(nil), limited(nil)); calls != 3 || code(err) != "rate_limited" ||
		!slices.Equal(waits, []time.Duration{time.Second, 2 * time.Second}) {
		t.Fatal(calls, err, waits)
	}
	for _, other := range []string{"unauthorized", "forbidden", "not_found", "bad_request", "timeout", "network", "invalid_response"} {
		if calls, err := run(fail(other, "")); calls != 1 || code(err) != other || waits != nil {
			t.Error(other, calls, err)
		}
	}
	if calls, _ := run(errors.New("boom")); calls != 1 {
		t.Error(calls)
	}
	if calls, err := run(limited(new(120))); calls != 1 || code(err) != "rate_limited" || waits != nil {
		t.Error(calls, err, waits)
	}
	// The wait of the client ends with its request.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := sleep(ctx, time.Minute); !errors.Is(err, context.Canceled) {
		t.Error(err)
	}
	if err := sleep(t.Context(), time.Millisecond); err != nil {
		t.Error(err)
	}
}

func TestParseRetryAfter(t *testing.T) {
	now := time.Date(2026, 10, 6, 12, 0, 0, 0, time.UTC)
	for value, want := range map[string]int{"0": 0, " 17 ": 17, "999999": 3600, "Tue, 06 Oct 2026 12:00:30 GMT": 30,
		"Tue, 06 Oct 2026 11:00:00 GMT": 0} {
		if got := parseRetryAfter(value, now); got == nil || *got != want {
			t.Error(value, got)
		}
	}
	for _, value := range []string{"", "  ", "soon", "-5", "1.5", "12abc"} {
		if got := parseRetryAfter(value, now); got != nil {
			t.Error(value, *got)
		}
	}
}
