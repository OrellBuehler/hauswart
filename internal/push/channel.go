// Package push is push: notifications for the browsers and installed web apps a person switched it on for, and for their
// iPhones (apple.go). Both are notification channels of the core like an adapter's; the core decided before whether and
// when to push. For browsers nothing has to be configured: the message is encrypted for the browser and goes to its push
// service (Apple, Google, Mozilla, Microsoft), which cannot read it.
package push

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	channelName = "web_push"
	// How long a push service keeps a message for a device that is off: as long as the core retries one.
	ttlSeconds = 24 * 60 * 60
	// Short, because whoever writes a comment waits for it; the core tries again later.
	timeout = 5 * time.Second
	maxText = 600
	// Who sends, for a push service that has a question; a browser on localhost gives no usable address.
	projectURL = "https://github.com/OrellBuehler/hauswart"
	// A test message, and where a tap on it leads.
	testTag, testPath = "hw-test", "/settings/notifications"
)

// unhurried is what can wait until the device wakes up by itself.
func unhurried(n core.DeliverableNotification) bool { return n.Kind == "digest" || n.Kind == "info" }

// completable says whether the notification is about a task its receiver can complete.
func completable(n core.DeliverableNotification, actions []core.ChannelAction) bool {
	return n.TaskID != nil && slices.ContainsFunc(actions, func(a core.ChannelAction) bool { return a.Kind == "complete" })
}

// Register adds the channels to the core and returns what undoes it.
func Register() (remove func()) {
	browsers := core.NotificationChannels.Register(channelName, channel{})
	phones := core.NotificationChannels.Register(appChannelName, appChannel{})
	return func() { browsers(); phones() }
}

// pushMessage is a declarative one (`web_push: 8030`, lib/pwa/push.ts): Safari shows it and opens navigate by itself,
// every other browser hands it to the service worker.
type pushMessage struct {
	WebPush      int `json:"web_push"`
	Notification struct {
		Title    string   `json:"title"`
		Body     string   `json:"body"`
		Lang     string   `json:"lang"`
		Tag      string   `json:"tag"`
		Navigate string   `json:"navigate"`
		Data     pushData `json:"data"`
	} `json:"notification"`
}

type pushData struct {
	URL  string    `json:"url"`
	Task *pushTask `json:"task,omitzero"`
}

// pushTask is what the buttons of a task's reminder need.
type pushTask struct {
	ID             string  `json:"id"`
	OccurrenceKey  *string `json:"occurrenceKey"`
	NotificationID string  `json:"notificationId"`
	TimeZone       string  `json:"timeZone"`
	DoneLabel      string  `json:"doneLabel"`
	TomorrowLabel  string  `json:"tomorrowLabel"`
}

// messageFor makes the payload for the device that knows the app by origin.
func messageFor(origin, locale, title, body, tag string, data pushData) pushMessage {
	m := pushMessage{WebPush: 8030}
	n := &m.Notification
	n.Title, n.Body, n.Lang, n.Tag, n.Navigate, n.Data = title, body, locale, tag, origin+data.URL, data
	return m
}

func clip(text string) string {
	if js.Len(text) <= maxText {
		return text
	}
	return js.Cut(text, maxText-1) + "…"
}

// post sends one message to one device and answers the status of its push service. It touches no database, so that
// several may run at once.
func post(ctx context.Context, device row.PushSubscription, message pushMessage, urgency string, now int64) (int, error) {
	payload, err := json.Marshal(message)
	if err != nil {
		return 0, err
	}
	body, err := encrypt(payload, device.P256dh, device.Auth)
	if err != nil {
		return 0, err
	}
	subject := projectURL
	if strings.HasPrefix(device.Origin, "https:") {
		subject = device.Origin
	}
	auth, err := authorization(device.Endpoint, subject, now)
	if err != nil {
		return 0, err
	}
	topic := sha256.Sum256([]byte(message.Notification.Tag))
	header := http.Header{}
	header.Set("Authorization", auth)
	header.Set("Content-Encoding", "aes128gcm")
	header.Set("Content-Type", "application/octet-stream")
	header.Set("TTL", strconv.Itoa(ttlSeconds))
	header.Set("Urgency", urgency)
	header.Set("Topic", b64.EncodeToString(topic[:])[:32])
	// A client that hangs up does not stop a message that others wait for.
	return netguard.Post(context.WithoutCancel(ctx), device.Endpoint, header, body, timeout)
}

// settle writes down what became of a post. A push service that no longer knows the device (404, 410) means the browser
// dropped the subscription: the row goes and nothing is recorded.
func settle(c *app.Ctx, device row.PushSubscription, status int, failed error, now int64) (core.DeliveryOutcome, error) {
	out := core.DeliveryOutcome{Status: "failed", Target: device.ID}
	if failed != nil {
		unreached, ok := errors.AsType[*netguard.FetchError](failed)
		if !ok {
			return out, failed
		}
		out.Error = unreached.Code
		return out, nil
	}
	// The browser may have renewed itself with another address in the meantime.
	const asked = "WHERE id = ? AND endpoint = ?"
	var err error
	switch {
	case status == http.StatusNotFound || status == http.StatusGone:
		out.Status, out.Error = "skipped", "gone"
		_, err = db.Delete[row.PushSubscription](c.DB, asked, device.ID, device.Endpoint)
	case status < 200 || status > 299:
		out.Error = "http_" + strconv.Itoa(status)
	default:
		out.Status = "sent"
		// updated_at says when the browser last renewed itself, so it stays.
		_, err = db.Update[row.PushSubscription](c.DB, db.Set{"last_sent_at": now, "updated_at": device.UpdatedAt},
			asked, device.ID, device.Endpoint)
	}
	return out, err
}

type channel struct{}

func (channel) Deliver(ctx context.Context, c *app.Ctx, n core.DeliverableNotification, to core.Recipient,
	actions []core.ChannelAction, targets []string,
) ([]core.DeliveryOutcome, error) {
	devices, err := devicesOf(c, to.ID)
	if err != nil {
		return nil, err
	}
	if targets != nil {
		devices = slices.DeleteFunc(devices, func(d row.PushSubscription) bool { return !slices.Contains(targets, d.ID) })
	}
	title, body := core.PushText(n, to.Locale)
	body = clip(body)
	data := pushData{URL: core.PushPath(n.URL)}
	if completable(n, actions) {
		data.Task = &pushTask{ID: *n.TaskID, OccurrenceKey: n.OccurrenceKey, NotificationID: n.ID,
			TimeZone: config.TimeZone(), DoneLabel: i18n.T(to.Locale, "push_action_done"),
			TomorrowLabel: i18n.T(to.Locale, "snooze_tomorrow")}
	}
	urgency := "high"
	if unhurried(n) {
		urgency = "normal"
	}
	now := clock.Now()
	type result struct {
		status int
		err    error
	}
	results := make([]result, len(devices))
	var sending sync.WaitGroup
	for i, d := range devices {
		message := messageFor(d.Origin, to.Locale, title, body, core.PushTag(n), data)
		sending.Go(func() { results[i].status, results[i].err = post(ctx, d, message, urgency, now) })
	}
	sending.Wait()
	out := make([]core.DeliveryOutcome, len(devices))
	for i, d := range devices {
		if out[i], err = settle(c, d, results[i].status, results[i].err, now); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// SendTest sends a message to one of the caller's devices, at once and whatever their preferences say, so they see
// whether it arrives.
func SendTest(ctx context.Context, c *app.Ctx, id string) (out contract.PushTestResponse, err error) {
	if d, err := phoneOf(c, id); err != nil {
		return out, err
	} else if d != nil {
		return sendTestToPhone(ctx, c, *d)
	}
	device, err := deviceOf(c, c.User.ID, id)
	if err != nil {
		return out, err
	}
	locale := c.User.Locale
	message := messageFor(device.Origin, locale, i18n.T(locale, "app_name"), i18n.T(locale, "push_test_body"), testTag,
		pushData{URL: testPath})
	status, failed := post(ctx, device, message, "high", c.Now)
	outcome, err := settle(c, device, status, failed, c.Now)
	if err != nil {
		return out, err
	}
	return testResult(outcome), nil
}

func testResult(outcome core.DeliveryOutcome) (out contract.PushTestResponse) {
	out.Status = outcome.Status
	switch {
	case outcome.Status == "skipped":
		out.Status = "gone"
	case outcome.Error != "":
		out.Error = &outcome.Error
	}
	return out
}
