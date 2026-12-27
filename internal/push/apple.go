package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	appChannelName = "app_push"
	// The iPhone app; a key belongs to the developer account the app is published from.
	bundleID = "ch.orellbuehler.hauswart"
	// Apple refuses a token older than an hour and one that is made anew more often than every 20 minutes.
	appleRenewAfterMS = 40 * 60 * 1000
)

// apple is where messages for the iPhone app go, by the environment the app names.
var apple = struct {
	hosts  map[string]string
	client *http.Client
}{map[string]string{
	contract.ApnsEnvironmentProduction: "https://api.push.apple.com",
	contract.ApnsEnvironmentSandbox:    "https://api.sandbox.push.apple.com",
}, appleClient(nil)}

// appleClient speaks HTTP/2 only, as Apple does.
func appleClient(config *tls.Config) *http.Client {
	protocols := &http.Protocols{}
	protocols.SetHTTP2(true)
	return &http.Client{Transport: &http.Transport{Protocols: protocols, TLSClientConfig: config, IdleConnTimeout: time.Minute}}
}

// SetTestApple is for tests only: messages go to a server of theirs.
func SetTestApple(server string, certificates *x509.CertPool) {
	apple.hosts = map[string]string{contract.ApnsEnvironmentProduction: server, contract.ApnsEnvironmentSandbox: server + "/sandbox"}
	apple.client = appleClient(&tls.Config{RootCAs: certificates, MinVersion: tls.VersionTLS13})
}

type appleKey struct {
	key           *ecdsa.PrivateKey
	keyID, teamID string
	source        string
}

var appleKeys struct {
	sync.Mutex
	read *appleKey
	// The signed token of read and when it was made.
	token string
	at    int64
}

var (
	pemLine   = regexp.MustCompile(`-----[^-]+-----`)
	appleID   = regexp.MustCompile(`^[A-Z0-9]{10}$`)
	blanks    = regexp.MustCompile(`\\n|\s`)
	appleWord = regexp.MustCompile(`"reason"\s*:\s*"([A-Za-z]{1,60})"`)
)

// readAppleKey takes the content of the .p8 file, also on one line, with \n for the line breaks or without its first and
// last line.
func readAppleKey(text string) (*ecdsa.PrivateKey, error) {
	body := blanks.ReplaceAllString(pemLine.ReplaceAllString(text, ""), "")
	der, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(body, "="))
	if err != nil {
		return nil, err
	}
	key, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return nil, err
	}
	if ec, ok := key.(*ecdsa.PrivateKey); ok && ec.Curve == elliptic.P256() {
		return ec, nil
	}
	return nil, errors.New("not a P-256 key")
}

// configuredAppleKey is the key for Apple's push service (HAUSWART_APNS_KEY, _KEY_ID, _TEAM_ID), nil when none is set. The
// error for an incomplete or unreadable one never has the value in it.
func configuredAppleKey() (*appleKey, error) {
	text, keyID, teamID := js.Trim(os.Getenv("HAUSWART_APNS_KEY")), js.Trim(os.Getenv("HAUSWART_APNS_KEY_ID")),
		js.Trim(os.Getenv("HAUSWART_APNS_TEAM_ID"))
	if text == "" && keyID == "" && teamID == "" {
		return nil, nil
	}
	appleKeys.Lock()
	defer appleKeys.Unlock()
	source := text + "\n" + keyID + "\n" + teamID
	if appleKeys.read != nil && appleKeys.read.source == source {
		return appleKeys.read, nil
	}
	if text == "" || !appleID.MatchString(keyID) || !appleID.MatchString(teamID) {
		return nil, errors.New("HAUSWART_APNS_KEY, HAUSWART_APNS_KEY_ID and HAUSWART_APNS_TEAM_ID belong together: " +
			"set all three (the two ids have 10 characters) or none.")
	}
	key, err := readAppleKey(text)
	if err != nil {
		// Without the cause: it could carry the key.
		return nil, errors.New("HAUSWART_APNS_KEY is not a key for Apple's push service. " +
			"Use the content of the .p8 file from the Apple Developer portal.")
	}
	appleKeys.read = &appleKey{key: key, keyID: keyID, teamID: teamID, source: source}
	appleKeys.token = ""
	return appleKeys.read, nil
}

// CheckAppleKey reads the key at the start, so that a wrong one is seen at once.
func CheckAppleKey() error {
	_, err := configuredAppleKey()
	return err
}

func (k *appleKey) authorization(now int64) (string, error) {
	appleKeys.Lock()
	defer appleKeys.Unlock()
	if appleKeys.read != k || appleKeys.token == "" || now-appleKeys.at > appleRenewAfterMS || now < appleKeys.at {
		token, err := signToken(`{"kid":"`+k.keyID+`","alg":"ES256"}`, struct {
			Iss string `json:"iss"`
			Iat int64  `json:"iat"`
		}{k.teamID, now / 1000}, k.key)
		if err != nil {
			return "", err
		}
		appleKeys.read, appleKeys.token, appleKeys.at = k, token, now
	}
	return "bearer " + appleKeys.token, nil
}

func forgetAppleToken() {
	appleKeys.Lock()
	defer appleKeys.Unlock()
	appleKeys.token = ""
}

type appMessage struct {
	APS struct {
		Alert struct {
			Title string `json:"title"`
			Body  string `json:"body"`
		} `json:"alert"`
		Sound string `json:"sound"`
	} `json:"aps"`
	// URL is where a tap leads.
	URL  string   `json:"url"`
	Task *appTask `json:"task,omitzero"`
}

type appTask struct {
	ID            string  `json:"id"`
	OccurrenceKey *string `json:"occurrenceKey"`
}

func appMessageFor(title, body, url string, task *appTask) appMessage {
	m := appMessage{URL: url, Task: task}
	m.APS.Alert.Title, m.APS.Alert.Body, m.APS.Sound = title, body, "default"
	return m
}

// postToPhone sends one message to one phone and answers Apple's status and, for a refusal, its reason: a word such as
// BadDeviceToken, or the status when there is none. A newer message with the same tag replaces the older one. It touches
// no database, so that several may run at once.
func postToPhone(ctx context.Context, key *appleKey, d phone, payload []byte, tag string, urgent bool, now int64) (int, string, error) {
	auth, err := key.authorization(now)
	if err != nil {
		return 0, "", err
	}
	// A client that hangs up does not stop a message that others wait for.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apple.hosts[d.Environment]+"/3/device/"+*d.DeviceToken, bytes.NewReader(payload))
	if err != nil {
		return 0, "", err
	}
	priority := "5"
	if urgent {
		priority = "10"
	}
	for name, value := range map[string]string{
		"Authorization": auth, "Content-Type": "application/json", "Apns-Topic": bundleID, "Apns-Push-Type": "alert",
		"Apns-Priority": priority, "Apns-Expiration": strconv.FormatInt(now/1000+ttlSeconds, 10), "Apns-Collapse-Id": tag,
	} {
		req.Header.Set(name, value)
	}
	res, err := apple.client.Do(req)
	if err != nil {
		logs.Warn("push.apple_unreachable", "error", logs.Kind(err))
		return 0, "unreachable", nil
	}
	defer res.Body.Close()
	if res.StatusCode >= 200 && res.StatusCode <= 299 {
		return res.StatusCode, "", nil
	}
	reason := "http_" + strconv.Itoa(res.StatusCode)
	if text, err := io.ReadAll(io.LimitReader(res.Body, 4096)); err == nil {
		if word := appleWord.FindSubmatch(text); word != nil {
			reason = string(word[1])
		}
	}
	return res.StatusCode, reason, nil
}

// sendToPhones sends one message to several phones and writes down what became of it. When Apple says that a phone's
// address has ended (410), it is forgotten until the app sends a new one.
func sendToPhones(ctx context.Context, c *app.Ctx, key *appleKey, phones []phone, message appMessage, tag string, urgent bool, now int64,
) ([]core.DeliveryOutcome, error) {
	payload, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	type result struct {
		status int
		reason string
		err    error
	}
	results := make([]result, len(phones))
	var sending sync.WaitGroup
	for i, d := range phones {
		if d.DeviceToken != nil {
			sending.Go(func() {
				results[i].status, results[i].reason, results[i].err = postToPhone(ctx, key, d, payload, tag, urgent, now)
			})
		}
	}
	sending.Wait()
	out := make([]core.DeliveryOutcome, len(phones))
	for i, d := range phones {
		r := results[i]
		if r.err != nil {
			return nil, r.err
		}
		set := db.Set{}
		switch {
		case d.DeviceToken == nil:
			out[i] = core.DeliveryOutcome{Status: "skipped", Target: d.ID, Error: "gone"}
			continue
		case r.status == http.StatusGone:
			out[i] = core.DeliveryOutcome{Status: "skipped", Target: d.ID, Error: "gone"}
			set["device_token"] = nil
		case r.reason != "":
			out[i] = core.DeliveryOutcome{Status: "failed", Target: d.ID, Error: r.reason}
			if r.reason == "ExpiredProviderToken" {
				forgetAppleToken()
			}
			continue
		default:
			out[i] = core.DeliveryOutcome{Status: "sent", Target: d.ID}
			set["last_sent_at"] = now
		}
		// updated_at says when the app last renewed itself, so it stays; the app may have sent another address in the meantime.
		set["updated_at"] = d.UpdatedAt
		if _, err := db.Update[row.PushAppDevice](c.DB, set, "WHERE id = ? AND device_token = ?", d.ID, *d.DeviceToken); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// phoneRemindsOf says whether a phone that plans reminders itself says this already: it does so on the day a task is due
// and after it, for tasks with a fixed date only (ReminderPlanner and ReminderSync in the app).
func phoneRemindsOf(c *app.Ctx, n core.DeliverableNotification) (bool, error) {
	if n.TaskID == nil || n.Kind != contract.NotificationKindDue && n.Kind != contract.NotificationKindOverdue {
		return false, nil
	}
	state, err := db.Find[row.TaskState](c.DB, "WHERE task_id = ?", *n.TaskID)
	return err == nil && state != nil && state.DueDate != nil && state.DueKind != contract.DueKindEstimated, err
}

// appChannel is push to the iPhone app, sent by this server with the household's own Apple key. Apple can read the text,
// unlike with web push. Without a key the channel has nothing to do.
type appChannel struct{}

func (appChannel) Deliver(ctx context.Context, c *app.Ctx, n core.DeliverableNotification, to core.Recipient,
	actions []core.ChannelAction, targets []string,
) ([]core.DeliveryOutcome, error) {
	key, err := configuredAppleKey()
	if err != nil || key == nil {
		return nil, err
	}
	now := clock.Now()
	phones, err := phonesOf(c, to.ID, now)
	if err != nil || len(phones) == 0 {
		return nil, err
	}
	reminded, err := phoneRemindsOf(c, n)
	if err != nil {
		return nil, err
	}
	phones = slices.DeleteFunc(phones, func(d phone) bool {
		return targets != nil && !slices.Contains(targets, d.ID) || d.RemindsItself && reminded
	})
	var task *appTask
	if completable(n, actions) {
		task = &appTask{*n.TaskID, n.OccurrenceKey}
	}
	title, body := core.PushText(n, to.Locale)
	message := appMessageFor(title, clip(body), core.PushPath(n.URL), task)
	return sendToPhones(ctx, c, key, phones, message, core.PushTag(n), !unhurried(n), now)
}

// sendTestToPhone sends a message to one phone, at once and whatever the person's preferences say.
func sendTestToPhone(ctx context.Context, c *app.Ctx, d phone) (out contract.PushTestResponse, err error) {
	key, err := configuredAppleKey()
	if err != nil {
		return out, err
	}
	if key == nil {
		return testResult(core.DeliveryOutcome{Status: "failed", Error: "no_key"}), nil
	}
	locale := c.User.Locale
	message := appMessageFor(i18n.T(locale, "app_name"), i18n.T(locale, "push_test_body"), testPath, nil)
	outcomes, err := sendToPhones(ctx, c, key, []phone{d}, message, testTag, true, c.Now)
	if err != nil {
		return out, err
	}
	return testResult(outcomes[0]), nil
}
