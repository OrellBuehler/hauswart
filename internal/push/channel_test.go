package push

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func newBrowser(t *testing.T) fakeBrowser {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	secret := make([]byte, 16)
	rand.Read(secret)
	return fakeBrowser{key, secret, contract.PushDeviceRequestKeys{P256dh: b64.EncodeToString(key.PublicKey().Bytes()),
		Auth: b64.EncodeToString(secret)}}
}

func open(b fakeBrowser, sender *ecdh.PublicKey, salt, sealed []byte) ([]byte, error) {
	shared, err := b.key.ECDH(sender)
	if err != nil {
		return nil, err
	}
	info := "WebPush: info\x00" + string(b.key.PublicKey().Bytes()) + string(sender.Bytes())
	secret, err := hkdf.Key(sha256.New, shared, b.auth, info, 32)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, secret, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, secret, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, nonce, sealed, nil)
}

type received struct {
	path   string
	header http.Header
	body   []byte
}

// pushService answers status() and keeps what it was sent.
type pushService struct {
	url string
	mu  sync.Mutex
	got []received
}

func newPushService(t *testing.T, status func() int) *pushService {
	s := &pushService{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		s.got = append(s.got, received{r.URL.Path, r.Header.Clone(), body})
		s.mu.Unlock()
		code := status()
		if code == http.StatusTemporaryRedirect {
			w.Header().Set("Location", "/elsewhere")
		}
		w.WriteHeader(code)
	}))
	t.Cleanup(server.Close)
	s.url = server.URL
	return s
}

func answering(code int) func() int { return func() int { return code } }

func (s *pushService) paths() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []string{}
	for _, r := range s.got {
		out = append(out, r.path)
	}
	slices.Sort(out)
	return out
}

const origin = "https://hauswart.example.org"

// 2026-06-15 12:00 in Zurich.
const noon = 1781517600000

type household struct {
	t *testing.T
	c *app.Ctx
}

// newHousehold is an empty database with the channel registered and a fake web that fetches on loopback.
func newHousehold(t *testing.T) household {
	devKey(t)
	t.Setenv("HAUSWART_TZ", "Europe/Zurich")
	netguard.SetTestPolicy(true, nil)
	t.Cleanup(Register())
	return household{t, app.New(golden.NewDB(t).Session(), noon)}
}

func (h household) user(name, locale string) row.User {
	h.t.Helper()
	u, err := db.Insert[row.User](h.c.DB, db.Set{"username": name, "password_hash": "x", "role": "member", "locale": locale})
	if err != nil {
		h.t.Fatal(err)
	}
	return u
}

func (h household) device(user row.User, endpoint string) (contract.PushDevice, fakeBrowser) {
	h.t.Helper()
	_, session, err := auth.CreateSession(h.c.DB, user.ID, h.c.Now)
	if err != nil {
		h.t.Fatal(err)
	}
	b := newBrowser(h.t)
	signedIn(h.c, user.ID, session.ID)
	d, err := Add(h.c, origin, contract.PushDeviceRequest{Endpoint: endpoint, Keys: b.keys, Label: "Chrome, Android"})
	if err != nil {
		h.t.Fatal(err)
	}
	return d, b
}

// report tells everybody but the reporter about a new defect.
func (h household) report(reporter row.User, title string) {
	h.t.Helper()
	h.c.User = &app.User{ID: reporter.ID, Username: reporter.Username}
	core.NotifyNewDefect(h.t.Context(), h.c, "d1", title)
}

func (h household) deliveries() []row.NotificationDelivery {
	h.t.Helper()
	out, err := db.List[row.NotificationDelivery](h.c.DB, "ORDER BY error_code")
	if err != nil {
		h.t.Fatal(err)
	}
	return out
}

func (h household) devices() []row.PushSubscription {
	h.t.Helper()
	out, err := db.List[row.PushSubscription](h.c.DB, "")
	if err != nil {
		h.t.Fatal(err)
	}
	return out
}

func TestSendsToEachDevice(t *testing.T) {
	h := newHousehold(t)
	service := newPushService(t, answering(http.StatusCreated))
	anna, ben := h.user("anna", "en"), h.user("ben", "de")
	phone, phoneBrowser := h.device(anna, service.url+"/phone")
	laptop, _ := h.device(anna, service.url+"/laptop")
	h.device(ben, service.url+"/ben")

	h.report(ben, "Boiler")

	if got := service.paths(); !slices.Equal(got, []string{"/laptop", "/phone"}) {
		t.Fatalf("sent to %v", got)
	}
	sent := service.got[slices.IndexFunc(service.got, func(r received) bool { return r.path == "/phone" })]
	if strings.Contains(string(sent.body), "Boiler") {
		t.Error("the text is readable on the way")
	}
	message := phoneBrowser.read(t, sent.body)
	n := message.Notification
	if message.WebPush != 8030 || n.Title != "New defect" || !strings.Contains(n.Body, "Boiler") || n.Lang != "en" ||
		!strings.HasPrefix(n.Tag, "hw-n-") || n.Navigate != origin+"/defects/d1" || n.Data.URL != "/defects/d1" || n.Data.Task != nil {
		t.Errorf("message %+v", message)
	}
	for name, want := range map[string]string{"Content-Encoding": "aes128gcm", "Urgency": "high", "Ttl": "86400",
		"Content-Type": "application/octet-stream"} {
		if got := sent.header.Get(name); got != want {
			t.Errorf("%s: %s", name, got)
		}
	}
	if len(sent.header.Get("Topic")) != 32 || !strings.HasPrefix(sent.header.Get("Authorization"), "vapid t=") {
		t.Errorf("headers %v", sent.header)
	}
	got := map[string]string{}
	for _, d := range h.deliveries() {
		if d.UserID == anna.ID {
			got[d.Target] = d.Channel + " " + d.Status
		}
	}
	if len(got) != 2 || got[phone.ID] != "web_push sent" || got[laptop.ID] != "web_push sent" {
		t.Errorf("deliveries %v", got)
	}
	for _, d := range h.devices() {
		if (d.LastSentAt != nil) != (d.UserID == anna.ID) || d.UpdatedAt != d.CreatedAt {
			t.Errorf("device %+v", d)
		}
	}
}

func TestButtonsOfATaskReminder(t *testing.T) {
	h := newHousehold(t)
	service := newPushService(t, answering(http.StatusCreated))
	anna := h.user("anna", "de")
	_, phone := h.device(anna, service.url+"/phone")
	parsed, err := schema.ParseJSON([]byte(`{"title":"Filter","trigger":{"v":1,"type":"interval",` +
		`"every":30,"unit":"day","anchor":"schedule","startDate":"2026-06-15"}}`))
	if err != nil {
		t.Fatal(err)
	}
	in, issues, err := schema.ParseInto[contract.CreateTaskRequest](contract.OpTasksCreate.Body, parsed)
	if err != nil || len(issues) > 0 {
		t.Fatal(issues, err)
	}
	task, err := core.CreateTask(h.c, in, &anna.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := core.SweepTasks(h.c); err != nil {
		t.Fatal(err)
	}
	// The digest of the day goes out too; it has no buttons.
	var n struct {
		Title, Tag string
		Data       pushData
	}
	for _, r := range service.got {
		if m := phone.read(t, r.body).Notification; m.Data.Task != nil {
			n.Title, n.Tag, n.Data = m.Title, m.Tag, m.Data
		}
	}
	button := n.Data.Task
	if n.Title != "Fällig" || n.Tag != "hw-task-"+task.ID || !strings.Contains(n.Data.URL, task.ID) || button == nil ||
		button.ID != task.ID || button.OccurrenceKey == nil || *button.OccurrenceKey != "2026-06-15" || button.NotificationID == "" ||
		button.TimeZone != "Europe/Zurich" || button.DoneLabel != "Erledigt" || button.TomorrowLabel != "Morgen" {
		t.Errorf("notification %+v, task %+v", n, button)
	}
}

func TestLongTextFitsOneMessage(t *testing.T) {
	h := newHousehold(t)
	service := newPushService(t, answering(http.StatusCreated))
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	_, phone := h.device(anna, service.url+"/phone")
	h.report(ben, strings.Repeat("ü", 5000))
	body := phone.read(t, service.got[0].body).Notification.Body
	if len([]rune(body)) != maxText || !strings.HasSuffix(body, "…") {
		t.Errorf("%d characters", len([]rune(body)))
	}
}

func TestForgetsADeviceThatIsGone(t *testing.T) {
	for _, status := range []int{http.StatusNotFound, http.StatusGone} {
		h := newHousehold(t)
		service := newPushService(t, answering(status))
		anna, ben := h.user("anna", "de"), h.user("ben", "de")
		h.device(anna, service.url+"/phone")
		h.report(ben, "Riss")
		if len(h.devices()) != 0 || len(h.deliveries()) != 0 {
			t.Errorf("%d: %d devices, %d deliveries", status, len(h.devices()), len(h.deliveries()))
		}
	}
}

func TestKeepsADeviceThatRenewedItself(t *testing.T) {
	h := newHousehold(t)
	const renewed = "https://push.example.org/new"
	other := h.c.Fork()
	service := newPushService(t, func() int {
		if _, err := other.DB.Exec("UPDATE push_subscriptions SET endpoint = ?", renewed); err != nil {
			t.Error(err)
		}
		return http.StatusGone
	})
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.device(anna, service.url+"/old")
	h.report(ben, "Riss")
	if d := h.devices(); len(d) != 1 || d[0].Endpoint != renewed {
		t.Errorf("devices %+v", d)
	}
}

func TestRetriesOnlyTheDeviceThatFailed(t *testing.T) {
	h := newHousehold(t)
	down := true
	failing := newPushService(t, func() int {
		if down {
			return http.StatusServiceUnavailable
		}
		return http.StatusCreated
	})
	working := newPushService(t, answering(http.StatusCreated))
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	phone, _ := h.device(anna, failing.url+"/phone")
	h.device(anna, working.url+"/laptop")
	h.report(ben, "Riss")
	all := h.deliveries()
	i := slices.IndexFunc(all, func(d row.NotificationDelivery) bool { return d.Status == "failed" })
	if i < 0 || all[i].Target != phone.ID || *all[i].ErrorCode != "http_503" {
		t.Fatalf("deliveries %+v", all)
	}
	down = false
	h.c.Now += 5 * 60 * 1000
	if err := core.SweepSignals(h.c); err != nil {
		t.Fatal(err)
	}
	if len(failing.got) != 2 || len(working.got) != 1 {
		t.Errorf("%d and %d messages", len(failing.got), len(working.got))
	}
	for _, d := range h.deliveries() {
		if d.Status != "sent" {
			t.Errorf("delivery %+v", d)
		}
	}
}

func TestAddressesThatDoNotTakeAMessage(t *testing.T) {
	h := newHousehold(t)
	redirecting := newPushService(t, answering(http.StatusTemporaryRedirect))
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := closed.Addr().String()
	closed.Close()
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.device(anna, "http://"+address+"/phone")
	h.device(anna, redirecting.url+"/laptop")
	h.device(anna, "http://169.254.169.254/latest")
	h.report(ben, "Riss")
	codes := []string{}
	for _, d := range h.deliveries() {
		codes = append(codes, *d.ErrorCode)
	}
	if !slices.Equal(codes, []string{"blocked_host", "http_307", "unreachable"}) {
		t.Errorf("codes %v", codes)
	}
	if got := redirecting.paths(); !slices.Equal(got, []string{"/laptop"}) {
		t.Errorf("requests %v: the redirect is not followed", got)
	}
}

func TestSendsATestWhateverThePreferencesSay(t *testing.T) {
	h := newHousehold(t)
	service := newPushService(t, answering(http.StatusCreated))
	anna := h.user("anna", "de")
	device, phone := h.device(anna, service.url+"/phone")
	if _, err := db.Insert[row.NotificationPref](h.c.DB, db.Set{"user_id": anna.ID, "push_enabled": false,
		"push_stages": []string{}}); err != nil {
		t.Fatal(err)
	}
	h.c.User = &app.User{ID: anna.ID, Locale: "de"}
	out, err := SendTest(t.Context(), h.c, device.ID)
	if err != nil || out.Status != "sent" || out.Error != nil {
		t.Fatalf("%+v, %v", out, err)
	}
	n := phone.read(t, service.got[0].body).Notification
	if n.Title != "hauswart" || n.Tag != "hw-test" || n.Navigate != origin+"/settings/notifications" {
		t.Errorf("notification %+v", n)
	}
}

func TestASessionThatRanOutStaysForItsDevice(t *testing.T) {
	h := newHousehold(t)
	anna, ben := h.user("anna", "de"), h.user("ben", "de")
	h.device(anna, "https://push.example.org/phone")
	token, _, err := auth.CreateSession(h.c.DB, ben.ID, h.c.Now)
	if err != nil {
		t.Fatal(err)
	}
	later := h.c.Now + 2*auth.SessionMaxLifetimeMS
	sessions := func() []string {
		out, err := db.Query[string](h.c.DB, "SELECT user_id FROM sessions")
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if p, _, err := auth.ValidateSession(h.c.DB, token, later); err != nil || p != nil {
		t.Fatalf("%+v, %v", p, err)
	}
	if _, _, err := auth.PurgeCredentials(h.c.DB, later); err != nil {
		t.Fatal(err)
	}
	if got := sessions(); !slices.Equal(got, []string{anna.ID}) || len(h.devices()) != 1 {
		t.Errorf("sessions of %v, %d devices", got, len(h.devices()))
	}
	// Signing in deletes what ran out, too.
	if _, err := auth.IssueLogin(app.New(h.c.DB, later), ben.ID); err != nil {
		t.Fatal(err)
	}
	if got := sessions(); len(got) != 2 || len(h.devices()) != 1 {
		t.Errorf("sessions of %v, %d devices", got, len(h.devices()))
	}
}
