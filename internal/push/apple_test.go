package push

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json/v2"
	"encoding/pem"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// fakeApple is Apple's push service: it speaks HTTP/2, answers status and body and keeps what it was sent.
type fakeApple struct {
	key    *ecdsa.PrivateKey
	pem    string
	server *httptest.Server
	mu     sync.Mutex
	status int
	body   string
	got    []received
}

func newFakeApple(t *testing.T) *fakeApple {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	a := &fakeApple{key: key, pem: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), status: http.StatusOK}
	a.server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		a.mu.Lock()
		defer a.mu.Unlock()
		if r.ProtoMajor != 2 {
			t.Errorf("Apple was asked in %s", r.Proto)
		}
		a.got = append(a.got, received{r.URL.Path, r.Header.Clone(), body})
		w.WriteHeader(a.status)
		io.WriteString(w, a.body)
	}))
	a.server.EnableHTTP2 = true
	a.server.StartTLS()
	t.Cleanup(a.server.Close)
	before := apple
	t.Cleanup(func() { apple = before })
	SetTestApple(a.server.URL, a.server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs)
	t.Setenv("HAUSWART_APNS_KEY", a.pem)
	t.Setenv("HAUSWART_APNS_KEY_ID", "ABC1234567")
	t.Setenv("HAUSWART_APNS_TEAM_ID", "TEAM123456")
	return a
}

func (a *fakeApple) answers(status int, body string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.status, a.body = status, body
}

func (a *fakeApple) paths() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := []string{}
	for _, r := range a.got {
		out = append(out, r.path)
	}
	slices.Sort(out)
	return out
}

// issued is when the token of a request was made, once its signature is checked.
func (a *fakeApple) issued(t *testing.T, r received) int64 {
	t.Helper()
	token, ok := strings.CutPrefix(r.header.Get("Authorization"), "bearer ")
	parts := strings.Split(token, ".")
	if !ok || len(parts) != 3 {
		t.Fatalf("authorization %q", r.header.Get("Authorization"))
	}
	var header struct{ Alg, Kid string }
	var claims struct {
		Iss string
		Iat int64
	}
	for i, into := range []any{&header, &claims} {
		text, err := decode(parts[i])
		if err == nil {
			err = json.Unmarshal(text, into, json.MatchCaseInsensitiveNames(true))
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	signature, err := decode(parts[2])
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if header.Alg != "ES256" || header.Kid != "ABC1234567" || claims.Iss != "TEAM123456" ||
		!ecdsa.Verify(&a.key.PublicKey, sum[:], new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])) {
		t.Errorf("token %+v %+v", header, claims)
	}
	return claims.Iat * 1000
}

func addressOf(digit string) string { return strings.Repeat(digit, 64) }

func iPhone(digit string) contract.AppPushRequest {
	return contract.AppPushRequest{DeviceToken: addressOf(digit), Environment: contract.ApnsEnvironmentProduction}
}

// phone switches push on for the app of a new device token, and leaves the household called by it.
func (h household) phone(user row.User, in contract.AppPushRequest) row.PushAppDevice {
	h.t.Helper()
	clock.Set(h.c.Now)
	h.t.Cleanup(func() { clock.Set(0) })
	_, token, err := auth.CreateToken(h.c.DB, user.ID, contract.TokenKindMobile, "Phone", []string{"read", "write"}, nil)
	if err != nil {
		h.t.Fatal(err)
	}
	h.c.User = &app.User{ID: user.ID, Locale: user.Locale}
	h.c.Principal = &app.Principal{Token: &app.TokenInfo{ID: token.ID}}
	if _, err := AddApp(h.c, in); err != nil {
		h.t.Fatal(err)
	}
	d, err := callingPhone(h.c)
	if err != nil {
		h.t.Fatal(err)
	}
	return d.PushAppDevice
}

func (h household) phones() []row.PushAppDevice {
	h.t.Helper()
	out, err := db.List[row.PushAppDevice](h.c.DB, "ORDER BY created_at, rowid")
	if err != nil {
		h.t.Fatal(err)
	}
	return out
}

// deliver hands a notification to the channel for user, past their preferences.
func (h household) deliver(user row.User, n core.DeliverableNotification) []core.DeliveryOutcome {
	h.t.Helper()
	out, err := appChannel{}.Deliver(h.t.Context(), h.c, n, core.Recipient{ID: user.ID, Locale: user.Locale},
		[]core.ChannelAction{{ID: "x", Kind: "complete"}}, nil)
	if err != nil {
		h.t.Fatal(err)
	}
	return out
}

func (h household) task(title string) contract.Task {
	h.t.Helper()
	parsed, err := schema.ParseJSON([]byte(`{"title":"` + title + `","trigger":{"v":1,"type":"interval",` +
		`"every":30,"unit":"day","anchor":"schedule","startDate":"2026-06-15"}}`))
	if err != nil {
		h.t.Fatal(err)
	}
	in, issues, err := schema.ParseInto[contract.CreateTaskRequest](contract.OpTasksCreate.Body, parsed)
	if err != nil || len(issues) > 0 {
		h.t.Fatal(issues, err)
	}
	task, err := core.CreateTask(h.c, in, nil)
	if err != nil {
		h.t.Fatal(err)
	}
	return task
}

func TestSendsToEachPhone(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna, ben := h.user("anna", "en"), h.user("ben", "de")
	device := h.phone(anna, iPhone("a"))
	test := iPhone("b")
	test.Environment = contract.ApnsEnvironmentSandbox
	h.phone(anna, test)
	h.phone(ben, iPhone("c"))

	h.report(ben, "Boiler")

	if got := a.paths(); !slices.Equal(got, []string{"/3/device/" + addressOf("a"), "/sandbox/3/device/" + addressOf("b")}) {
		t.Fatalf("sent to %v", got)
	}
	sent := a.got[slices.IndexFunc(a.got, func(r received) bool { return strings.HasSuffix(r.path, "a") })]
	var message map[string]any
	if err := json.Unmarshal(sent.body, &message); err != nil {
		t.Fatal(err)
	}
	aps := message["aps"].(map[string]any)
	alert := aps["alert"].(map[string]any)
	if alert["title"] != "New defect" || !strings.Contains(alert["body"].(string), "Boiler") || aps["sound"] != "default" ||
		message["url"] != "/defects/d1" || len(message) != 2 {
		t.Errorf("message %s", sent.body)
	}
	for name, want := range map[string]string{"Apns-Topic": "ch.orellbuehler.hauswart", "Apns-Push-Type": "alert",
		"Apns-Priority": "10", "Apns-Expiration": strconv.FormatInt(h.c.Now/1000+24*60*60, 10)} {
		if got := sent.header.Get(name); got != want {
			t.Errorf("%s: %s", name, got)
		}
	}
	if tag := sent.header.Get("Apns-Collapse-Id"); !strings.HasPrefix(tag, "hw-n-") || len(tag) > 64 {
		t.Errorf("tag %q", tag)
	}
	if at := a.issued(t, sent); at != h.c.Now {
		t.Errorf("token of %d", at)
	}
	deliveries := h.deliveries()
	i := slices.IndexFunc(deliveries, func(d row.NotificationDelivery) bool { return d.Target == device.ID })
	if i < 0 || deliveries[i].Channel != "app_push" || deliveries[i].Status != "sent" {
		t.Errorf("deliveries %+v", deliveries)
	}
	for _, d := range h.phones() {
		if (d.LastSentAt != nil) != (d.UserID == anna.ID) || d.UpdatedAt != device.UpdatedAt {
			t.Errorf("phone %+v", d)
		}
	}
}

func TestAppleTokenIsKeptFor40Minutes(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	h.phone(h.user("anna", "de"), iPhone("a"))
	start := h.c.Now
	issued := []int64{}
	for _, minutes := range []int64{0, 39, 41, 60} {
		h.c.Now = start + minutes*60_000
		if out, err := SendAppTest(t.Context(), h.c); err != nil || out.Status != "sent" || out.Error != nil {
			t.Fatalf("%+v, %v", out, err)
		}
		issued = append(issued, (a.issued(t, a.got[len(a.got)-1])-start)/60_000)
	}
	if !slices.Equal(issued, []int64{0, 0, 41, 41}) {
		t.Errorf("tokens of %v", issued)
	}
}

func TestLeavesRemindersToThePhone(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna := h.user("anna", "de")
	itself := iPhone("a")
	itself.RemindsItself = true
	h.phone(anna, itself)
	h.phone(anna, iPhone("b"))
	task := h.task("Filter")
	if err := core.SweepTasks(h.c); err != nil {
		t.Fatal(err)
	}
	about := []string{}
	for _, r := range a.got {
		if strings.HasSuffix(r.path, "b") {
			about = append(about, string(r.body))
		} else if strings.Contains(string(r.body), `"task"`) {
			t.Errorf("sent to the phone that reminds of it itself: %s", r.body)
		}
	}
	want := `"url":"/tasks/` + task.ID + `","task":{"id":"` + task.ID + `","occurrenceKey":"2026-06-15"}}`
	if !slices.ContainsFunc(about, func(body string) bool {
		return strings.Contains(body, `"title":"Fällig"`) && strings.HasSuffix(body, want)
	}) {
		t.Errorf("sent %v, wanted one with %s", about, want)
	}

	n := core.DeliverableNotification{ID: "n1", UserID: &anna.ID, TaskID: &task.ID, TitleKey: "notification_comment",
		Params: map[string]any{"author": "Ben", "title": "Filter"}}
	for _, c := range []struct {
		kind  string
		phone int
	}{{"due", 0}, {"overdue", 0}, {"due_soon", 1}, {"digest", 1}, {"comment", 1}} {
		n.Kind = c.kind
		if got := len(h.deliver(anna, n)) - 1; got != c.phone {
			t.Errorf("%s: %d messages to the phone that reminds itself", c.kind, got)
		}
	}
	// It knows nothing of a task that is due by a reading or a guess.
	n.Kind = "due"
	for _, state := range []db.Set{{"due_kind": "estimated"}, {"due_kind": "condition", "due_date": nil}} {
		if _, err := db.Update[row.TaskState](h.c.DB, state, ""); err != nil {
			t.Fatal(err)
		}
		if got := len(h.deliver(anna, n)); got != 2 {
			t.Errorf("%v: %d messages", state, got)
		}
	}
}

func TestForgetsAnAddressThatHasEnded(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.phone(anna, iPhone("a"))
	caller, principal := h.c.User, h.c.Principal
	a.answers(http.StatusGone, `{"reason":"Unregistered","timestamp":1}`)
	h.report(ben, "Riss")
	if d := h.phones(); len(d) != 1 || d[0].DeviceToken != nil || len(h.deliveries()) != 0 {
		t.Fatalf("phones %+v, deliveries %+v", d, h.deliveries())
	}
	core.NotifyNewDefect(t.Context(), h.c, "d2", "Dach")
	if len(a.got) != 1 {
		t.Errorf("%d messages", len(a.got))
	}
	h.c.User, h.c.Principal = caller, principal
	if out, err := RenewApp(h.c, iPhone("d")); err != nil || !out.Enabled {
		t.Fatalf("%+v, %v", out, err)
	}
	a.answers(http.StatusOK, "")
	h.c.User = &app.User{ID: ben.ID}
	core.NotifyNewDefect(t.Context(), h.c, "d3", "Keller")
	if got := a.paths(); len(got) != 2 || got[1] != "/3/device/"+addressOf("d") {
		t.Errorf("sent to %v", got)
	}
}

func TestKeepsAnAddressTheAppRenewed(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna := h.user("anna", "de")
	h.phone(anna, iPhone("a"))
	old, err := phonesOf(h.c, anna.ID, h.c.Now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := RenewApp(h.c, iPhone("b")); err != nil {
		t.Fatal(err)
	}
	a.answers(http.StatusGone, "")
	if out, err := sendTestToPhone(t.Context(), h.c, old[0]); err != nil || out.Status != "gone" || out.Error != nil {
		t.Errorf("%+v, %v", out, err)
	}
	if d := h.phones(); d[0].DeviceToken == nil || *d[0].DeviceToken != addressOf("b") {
		t.Errorf("phone %+v", d[0])
	}
}

func TestRecordsApplesReasonAndTriesAgain(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.phone(anna, iPhone("a"))
	delivery := func(status, code string) {
		t.Helper()
		if d := h.deliveries(); len(d) != 1 || d[0].Status != status || d[0].ErrorCode != nil && *d[0].ErrorCode != code ||
			d[0].ErrorCode == nil && code != "" {
			t.Errorf("wanted %s %s, got %+v", status, code, d)
		}
	}
	again := func(minutes int64) {
		t.Helper()
		h.c.Now = noon + minutes*60_000
		clock.Set(h.c.Now)
		if err := core.SweepSignals(h.c); err != nil {
			t.Fatal(err)
		}
	}
	a.answers(http.StatusBadRequest, `{"reason":"BadDeviceToken"}`)
	h.report(ben, "Riss")
	delivery("failed", "BadDeviceToken")
	if d := h.phones(); d[0].DeviceToken == nil {
		t.Error("the address is gone")
	}
	a.answers(http.StatusServiceUnavailable, "<html>")
	again(5)
	delivery("failed", "http_503")
	a.answers(http.StatusOK, "")
	again(15)
	delivery("sent", "")
}

func TestAsksAnewWhenAppleFindsTheTokenTooOld(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	h.phone(h.user("anna", "de"), iPhone("a"))
	a.answers(http.StatusForbidden, `{"reason":"ExpiredProviderToken"}`)
	for range 2 {
		if out, err := SendAppTest(t.Context(), h.c); err != nil || out.Status != "failed" || *out.Error != "ExpiredProviderToken" {
			t.Fatalf("%+v, %v", out, err)
		}
		h.c.Now += 60_000
	}
	if first, second := a.issued(t, a.got[0]), a.issued(t, a.got[1]); second != first+60_000 {
		t.Errorf("tokens of %d and %d", first, second)
	}
}

func TestAppleThatCannotBeReached(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.phone(anna, iPhone("a"))
	a.server.Close()
	h.report(ben, "Riss")
	if d := h.deliveries(); len(d) != 1 || *d[0].ErrorCode != "unreachable" {
		t.Errorf("deliveries %+v", d)
	}
}

func TestSignedOutAppsGetNothing(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	signedOut := h.phone(anna, iPhone("a"))
	h.phone(anna, iPhone("b"))
	if ok, err := auth.RevokeToken(h.c.DB, anna.ID, signedOut.TokenID, h.c.Now); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if d := h.phones(); len(d) != 1 || *d[0].DeviceToken != addressOf("b") {
		t.Errorf("phones %+v", d)
	}
	if _, err := db.Update[row.APIToken](h.c.DB, db.Set{"expires_at": dates.Instant(h.c.Now - 1)}, ""); err != nil {
		t.Fatal(err)
	}
	h.report(ben, "Riss")
	if len(a.got) != 0 {
		t.Errorf("sent to %v", a.paths())
	}
}

func TestWithoutAnAppleKey(t *testing.T) {
	h, a := newHousehold(t), newFakeApple(t)
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.phone(anna, iPhone("a"))
	for _, name := range []string{"KEY", "KEY_ID", "TEAM_ID"} {
		t.Setenv("HAUSWART_APNS_"+name, " ")
	}
	if out, err := SendAppTest(t.Context(), h.c); err != nil || out.Status != "failed" || *out.Error != "no_key" {
		t.Errorf("%+v, %v", out, err)
	}
	h.report(ben, "Riss")
	if len(a.got) != 0 || len(h.deliveries()) != 0 {
		t.Errorf("sent to %v, deliveries %+v", a.paths(), h.deliveries())
	}
}

func TestAppleKey(t *testing.T) {
	a := newFakeApple(t)
	lines := strings.Split(strings.TrimSpace(a.pem), "\n")
	for name, text := range map[string]string{
		"with its line breaks":            a.pem,
		"with \\n for them":               strings.ReplaceAll(a.pem, "\n", `\n`),
		"on one line":                     strings.ReplaceAll(a.pem, "\n", " "),
		"without its first and last line": strings.Join(lines[1:len(lines)-1], ""),
	} {
		t.Setenv("HAUSWART_APNS_KEY", text)
		if key, err := configuredAppleKey(); err != nil || key == nil || !key.key.Equal(a.key) {
			t.Errorf("%s: %v", name, err)
		}
	}
	other, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(other)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"something-private", base64.StdEncoding.EncodeToString(der)} {
		t.Setenv("HAUSWART_APNS_KEY", text)
		if err := CheckAppleKey(); err == nil || !strings.Contains(err.Error(), ".p8 file") || strings.Contains(err.Error(), text) {
			t.Errorf("%v", err)
		}
	}
	t.Setenv("HAUSWART_APNS_KEY", a.pem)
	for _, id := range []string{"", "TEAM12345", "team123456"} {
		t.Setenv("HAUSWART_APNS_TEAM_ID", id)
		if err := CheckAppleKey(); err == nil || !strings.Contains(err.Error(), "belong together") {
			t.Errorf("team %q: %v", id, err)
		}
	}
}
