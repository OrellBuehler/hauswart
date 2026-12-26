package kept

import (
	"cmp"
	"encoding/base64"
	"encoding/json/v2"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// A small fake of Kept's external API with what the tests need. All data is synthetic.

type fakeBill struct {
	bill
	PaidAmount int64   `json:"paidAmount"`
	Notes      *string `json:"notes"`
}

type fakeTx struct {
	transaction
	AccountID string `json:"accountId"`
}

type fakeCategory struct {
	category
	Color     *string `json:"color"`
	UpdatedAt string  `json:"updatedAt"`
}

type fakeAccount struct {
	account
	UpdatedAt string `json:"updatedAt"`
}

type fakeLink struct {
	ID         string `json:"id"`
	EntityType string `json:"entityType"`
	EntityID   string `json:"entityId"`
	Source     string `json:"source"`
	Label      string `json:"label"`
	URL        string `json:"url"`
	CreatedAt  string `json:"createdAt"`
}

const stamp = "2026-09-20T08:15:00.000Z"

func newBill(id string, change ...func(*fakeBill)) fakeBill {
	b := fakeBill{bill: bill{
		ID: id, Kind: "invoice", CreditorName: new("Muster Verwaltung AG"), Amount: new(int64(12345)), Currency: "CHF",
		IssueDate: new("2026-09-01"), DueDate: new("2026-10-01"), InvoiceNumber: new("INV-2026-17"), Status: "open",
		RemainingAmount: new(int64(12345)), URL: "https://kept.example.org/bills/" + id, UpdatedAt: stamp,
	}}
	for _, f := range change {
		f(&b)
	}
	return b
}

func newCategory(id, name string) fakeCategory {
	return fakeCategory{category: category{ID: id, Name: name, Kind: "expense"}, Color: new("#2a9d8f"), UpdatedAt: stamp}
}

// paidBill is a bill of 330.00 paid on 2026-04-20.
func paidBill(id string, change ...func(*fakeBill)) fakeBill {
	return newBill(id, append([]func(*fakeBill){func(b *fakeBill) {
		b.Status, b.Amount, b.RemainingAmount, b.LastPaymentDate = "paid", new(int64(33000)), new(int64(0)), new("2026-04-20")
	}}, change...)...)
}

func newTx(id string, change ...func(*fakeTx)) fakeTx {
	x := fakeTx{AccountID: "acc-0001", transaction: transaction{
		ID: id, BookingDate: "2026-09-20", Amount: -5000, Currency: "CHF", CounterpartyName: new("Beispiel Haushalt GmbH"),
		Description: new("Rechnung INV-2026-17"), CategoryID: new("cat-repair"), BillIDs: []string{},
		URL: "https://kept.example.org/accounts/acc-0001?tx=" + id, UpdatedAt: stamp,
	}}
	for _, f := range change {
		f(&x)
	}
	return x
}

type fakeRequest struct {
	method, path string
	query        url.Values
	header       http.Header
}

type injection struct {
	part, method, body string
	status, times      int
	header             map[string]string
}

type fake struct {
	*httptest.Server
	mu                  sync.Mutex
	token, prefix       string
	scopes, categoryIDs []string
	bills               []fakeBill
	transactions        []fakeTx
	categories          []fakeCategory
	accounts            []fakeAccount
	links               []fakeLink
	linked              int
	redirect            bool
	delay               time.Duration
	requests            []fakeRequest
	injections          []*injection
}

func newFake(t *testing.T) *fake {
	f := &fake{token: "kept_test-token", scopes: []string{"bills:read", "transactions:read", "recurring:read",
		"categories:read", "accounts:read", "links:write"}}
	f.Server = httptest.NewServer(f)
	t.Cleanup(f.Close)
	return f
}

// set changes what the fake holds while a run may be reading it.
func (f *fake) set(change func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	change()
}

func (f *fake) reply(part string, i injection) {
	f.set(func() {
		i.part, i.times = part, max(i.times, 1)
		f.injections = append(f.injections, &i)
	})
}

func (f *fake) fail(part, method string, status, times int) {
	f.reply(part, injection{method: method, status: status, times: times, body: `{"message":"Injected failure."}`})
}

// to is the requests below a path, of one method or with "" of any.
func (f *fake) to(path, method string) (out []fakeRequest) {
	f.set(func() {
		for _, r := range f.requests {
			if strings.HasPrefix(r.path, path) && (method == "" || r.method == method) {
				out = append(out, r)
			}
		}
	})
	return out
}

func (f *fake) forget() { f.set(func() { f.requests = nil }) }

func (f *fake) written() (out []fakeLink) {
	f.set(func() { out = slices.Clone(f.links) })
	return out
}

func answer(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.MarshalWrite(w, body)
}

func refuse(w http.ResponseWriter, status int) {
	answer(w, status, map[string]string{"message": "No."})
}

var bearer = regexp.MustCompile(`^Bearer (\S+)$`)

func (f *fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	delay := f.delay
	f.mu.Unlock()
	time.Sleep(delay)
	f.mu.Lock()
	defer f.mu.Unlock()
	root := f.prefix + "/api/external/v1"
	path, inside := strings.CutPrefix(r.URL.EscapedPath(), root)
	f.requests = append(f.requests, fakeRequest{r.Method, path, r.URL.Query(), r.Header.Clone()})
	if f.redirect {
		http.Redirect(w, r, f.URL+"/elsewhere", http.StatusFound)
		return
	}
	for _, i := range f.injections {
		if i.times > 0 && strings.Contains(path, i.part) && (i.method == "" || i.method == r.Method) {
			i.times--
			for name, value := range i.header {
				w.Header().Set(name, value)
			}
			w.WriteHeader(i.status)
			_, _ = io.WriteString(w, i.body)
			return
		}
	}
	token := bearer.FindStringSubmatch(r.Header.Get("Authorization"))
	switch {
	case !inside:
		refuse(w, 404)
	case token == nil || token[1] != f.token:
		refuse(w, 401)
	default:
		f.route(w, r, strings.Split(strings.Trim(path, "/"), "/"))
	}
}

func (f *fake) route(w http.ResponseWriter, r *http.Request, segments []string) {
	for i := range segments {
		segments[i], _ = url.PathUnescape(segments[i])
	}
	need := func(scope string) bool {
		if slices.Contains(f.scopes, scope) {
			return true
		}
		refuse(w, 403)
		return false
	}
	q := r.URL.Query()
	switch what := segments[0]; {
	case what == "me":
		var categoryIDs any
		if f.categoryIDs != nil {
			categoryIDs = f.categoryIDs
		}
		answer(w, 200, map[string]any{"id": "user-0001", "username": "muster", "displayName": "Muster Person", "locale": "de-CH",
			"defaultCurrency": "CHF", "extra": "x", "token": map[string]any{"scopes": f.scopes, "categoryIds": categoryIDs, "hash": "h"}})
	case what == "bills" && len(segments) == 1:
		if !need("bills:read") {
			return
		}
		var statuses []string
		if s := q.Get("status"); s != "" {
			statuses = strings.Split(s, ",")
		}
		rows := slices.DeleteFunc(slices.Clone(f.bills), func(b fakeBill) bool {
			return statuses != nil && !slices.ContainsFunc(statuses, func(status string) bool {
				switch status {
				case "open":
					return (b.Status == "open" || b.Status == "partially_paid") && !b.Overdue
				case "overdue":
					return b.Overdue
				}
				return b.Status == status
			})
		})
		fakePage(w, q, rows, func(b fakeBill) string { return b.UpdatedAt })
	case what == "bills" || what == "transactions" && len(segments) > 1:
		kind := strings.TrimSuffix(what, "s")
		scope := map[string]string{"bill": "bills:read", "transaction": "transactions:read"}[kind]
		if len(segments) == 3 {
			scope = "links:write"
		}
		if !need(scope) {
			return
		}
		var found any
		for _, b := range f.bills {
			if kind == "bill" && b.ID == segments[1] {
				found = b
			}
		}
		for _, x := range f.transactions {
			if kind == "transaction" && x.ID == segments[1] {
				found = x
			}
		}
		switch {
		case found == nil:
			refuse(w, 404)
		case len(segments) == 2:
			answer(w, 200, found)
		default:
			f.link(w, r, kind, segments[1])
		}
	case what == "transactions":
		if !need("transactions:read") {
			return
		}
		rows := slices.DeleteFunc(slices.Clone(f.transactions), func(x fakeTx) bool {
			return q.Has("categoryId") && (x.CategoryID == nil || *x.CategoryID != q.Get("categoryId")) || x.BookingDate < q.Get("from")
		})
		slices.SortStableFunc(rows, func(a, b fakeTx) int { return cmp.Compare(b.BookingDate, a.BookingDate) })
		fakePage(w, q, rows, func(x fakeTx) string { return x.UpdatedAt })
	case what == "links":
		if !need("links:write") {
			return
		}
		before := len(f.links)
		f.links = slices.DeleteFunc(f.links, func(l fakeLink) bool { return l.ID == segments[1] })
		if len(f.links) == before {
			refuse(w, 404)
			return
		}
		w.WriteHeader(204)
	case what == "categories":
		if need("categories:read") {
			fakePage(w, q, f.categories, func(c fakeCategory) string { return c.UpdatedAt })
		}
	case what == "accounts":
		if need("accounts:read") {
			fakePage(w, q, f.accounts, func(a fakeAccount) string { return a.UpdatedAt })
		}
	default:
		refuse(w, 404)
	}
}

func fakePage[T any](w http.ResponseWriter, q url.Values, rows []T, updatedAt func(T) string) {
	at := func(s string) time.Time {
		t, _ := time.Parse(time.RFC3339Nano, s)
		return t
	}
	rows = slices.DeleteFunc(slices.Clone(rows), func(one T) bool {
		return q.Has("updatedSince") && at(updatedAt(one)).Before(at(q.Get("updatedSince")))
	})
	limit := 50
	if n, err := strconv.Atoi(q.Get("limit")); err == nil {
		limit = n
	}
	from := 0
	if raw, err := base64.RawURLEncoding.DecodeString(q.Get("cursor")); err == nil && len(raw) > 0 {
		from, _ = strconv.Atoi(string(raw))
	}
	to := min(len(rows), from+limit)
	var next *string
	if to < len(rows) {
		next = new(base64.RawURLEncoding.EncodeToString([]byte(strconv.Itoa(to))))
	}
	answer(w, 200, map[string]any{"items": append([]T{}, rows[from:to]...), "nextCursor": next, "debug": true})
}

// link creates a link, or refreshes the label of the one with the same source and address.
func (f *fake) link(w http.ResponseWriter, r *http.Request, kind, id string) {
	var body map[string]string
	if r.Header.Get("Content-Type") != "application/json" || json.UnmarshalRead(r.Body, &body) != nil {
		refuse(w, 415)
		return
	}
	of := 0
	for i, l := range f.links {
		if l.EntityType == kind && l.EntityID == id {
			of++
			if l.Source == body["source"] && l.URL == body["url"] {
				f.links[i].Label = body["label"]
				answer(w, 200, f.links[i])
				return
			}
		}
	}
	if of >= 20 {
		refuse(w, 409)
		return
	}
	f.linked++
	made := fakeLink{ID: "link-" + strconv.Itoa(f.linked), EntityType: kind, EntityID: id, Source: body["source"],
		Label: body["label"], URL: body["url"], CreatedAt: stamp}
	f.links = append(f.links, made)
	answer(w, 201, made)
}
