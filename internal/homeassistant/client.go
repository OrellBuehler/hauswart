package homeassistant

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/netguard"
)

// The limits of a call; tests lower them. `/api/states` of a large installation is several megabytes.
var (
	requestTimeout       = 10 * time.Second
	maxJSONBytes   int64 = 20 << 20
	maxWsBytes     int64 = 20 << 20
)

// normalizeBaseURL: http or https without credentials, query, fragment or trailing slash; a path prefix (the sub-path of a
// reverse proxy) is kept. Private and loopback addresses are accepted on purpose: Home Assistant normally lives in the LAN.
func normalizeBaseURL(input string) (string, error) {
	u, ok := netguard.ParseURL(js.Trim(input))
	if !ok || u.Scheme != "http" && u.Scheme != "https" || u.User != nil && u.User.String() != "" {
		return "", fail("invalid_url")
	}
	return u.Scheme + "://" + u.Host + strings.TrimRight(u.EscapedPath(), "/"), nil
}

// A token is printable ASCII; a regexp of Go cannot repeat as often as its longest length asks for.
var tokenRe = regexp.MustCompile(`^[\x21-\x7e]+$`)

const maxTokenLength = 4096

// client makes the calls to one Home Assistant. Every failure is an *core.IntegrationError.
type client struct {
	base, token   string
	insecureTLS   bool
	allowLoopback bool
}

func newClient(base, token string, insecureTLS, allowLoopback bool) (client, error) {
	base, err := normalizeBaseURL(base)
	if err != nil {
		return client{}, err
	}
	// Before it can reach a header, where an error of the runtime would quote it.
	if len(token) > maxTokenLength || !tokenRe.MatchString(token) {
		return client{}, failWith("unauthorized", "the access token is not valid", nil)
	}
	return client{base, token, insecureTLS, allowLoopback}, nil
}

func clientFor(c core.ResolvedConnection) (client, error) {
	return newClient(c.BaseURL, c.Token, c.AllowInsecureTLS, c.AllowLoopback)
}

var tlsRe = regexp.MustCompile(`(?i)certificate|self[- ]signed|\bssl\b|\btls\b`)

// classify is what a failed request or a failed read of its answer means.
func classify(ctx context.Context, err error) error {
	if _, refused := errors.AsType[*netguard.PolicyError](err); refused {
		return failWith("blocked_host", "", err)
	}
	if ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) {
		return failWith("timeout", "", err)
	}
	if tlsRe.MatchString(err.Error()) {
		return failWith("tls", "", err)
	}
	return failWith("network", "the connection failed", err)
}

func statusError(status int) error {
	switch {
	case status >= 200 && status < 300:
		return nil
	case status >= 300 && status < 400:
		return fail("redirect")
	case status == 401:
		return fail("unauthorized")
	case status == 403:
		return fail("forbidden")
	case status == 404:
		return fail("not_found")
	case status == 408 || status == 429 || status >= 500:
		return fail("server")
	case status >= 400:
		return fail("bad_request")
	}
	return failWith("invalid_response", "status "+js.String(float64(status)), nil)
}

// request is one call of the REST API: bearer auth, no redirects, a deadline over the whole of it and a size limit.
func (h client) request(ctx context.Context, path string, query url.Values, send any) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	address := h.base + "/api/" + path
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	method, body := http.MethodGet, io.Reader(nil)
	if send != nil {
		text, err := json.Marshal(send, json.Deterministic(true))
		if err != nil {
			return nil, err
		}
		method, body = http.MethodPost, bytes.NewReader(text)
	}
	request, err := http.NewRequestWithContext(ctx, method, address, body)
	if err != nil {
		return nil, failWith("invalid_url", "", err)
	}
	request.Header.Set("Authorization", "Bearer "+h.token)
	request.Header.Set("Accept", "application/json")
	if send != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := netguard.Client(h.allowLoopback, h.insecureTLS).Do(request)
	if err != nil {
		return nil, classify(ctx, err)
	}
	defer response.Body.Close()
	if err := statusError(response.StatusCode); err != nil {
		return nil, err
	}
	data, err := netguard.ReadCapped(response, maxJSONBytes)
	if errors.Is(err, netguard.ErrTooLarge) {
		return nil, fail("too_large")
	}
	if err != nil {
		return nil, classify(ctx, err)
	}
	return data, nil
}

func (h client) get(ctx context.Context, path string) ([]byte, error) {
	return h.request(ctx, path, nil, nil)
}

func invalidInput(detail string) error { return failWith("invalid_input", detail, nil) }

func checkEntityID(id, domain string) error {
	if !entityIDRe.MatchString(id) || len(id) > 255 {
		return invalidInput("entity id is not valid")
	}
	if domain != "" && !strings.HasPrefix(id, domain+".") {
		return invalidInput("entity id must be a " + domain + " entity")
	}
	return nil
}

// checkEventUID: the id Home Assistant gave an event is any text, but not empty, not huge and without control characters.
func checkEventUID(uid string) error {
	if uid == "" || js.Len(uid) > 255 || strings.ContainsFunc(uid, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		return invalidInput("event id is not valid")
	}
	return nil
}

// config is what the connection test reads: version, time zone and location name, no coordinates.
func (h client) config(ctx context.Context) (haConfig, error) {
	data, err := h.get(ctx, "config")
	if err != nil {
		return haConfig{}, err
	}
	return readOne[wireConfig](data)
}

func (h client) states(ctx context.Context) ([]haState, error) {
	data, err := h.get(ctx, "states")
	if err != nil {
		return nil, err
	}
	return readList[wireState](data)
}

// state fails with not_found when the entity does not exist.
func (h client) state(ctx context.Context, id string) (haState, error) {
	if err := checkEntityID(id, ""); err != nil {
		return haState{}, err
	}
	data, err := h.get(ctx, "states/"+id)
	if err != nil {
		return haState{}, err
	}
	return readOne[wireState](data)
}

// entityStates are the states of the given entities. Home Assistant has no filter, so all states are read once; missing
// are the ids it does not know.
func (h client) entityStates(ctx context.Context, ids []string) (found []haState, missing []string, err error) {
	for _, id := range ids {
		if err := checkEntityID(id, ""); err != nil {
			return nil, nil, err
		}
	}
	all, err := h.states(ctx)
	if err != nil {
		return nil, nil, err
	}
	byID := make(map[string]haState, len(all))
	for _, s := range all {
		byID[s.EntityID] = s
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		if s, ok := byID[id]; ok {
			found = append(found, s)
		} else {
			missing = append(missing, id)
		}
	}
	return found, missing, nil
}

func (h client) calendars(ctx context.Context) ([]haCalendar, error) {
	data, err := h.get(ctx, "calendars")
	if err != nil {
		return nil, err
	}
	return readList[wireCalendar](data)
}

// events of a calendar entity between two instants.
func (h client) events(ctx context.Context, id string, from, to int64) ([]haEvent, error) {
	if err := checkEntityID(id, "calendar"); err != nil {
		return nil, err
	}
	if to <= from {
		return nil, invalidInput("end must be after start")
	}
	data, err := h.request(ctx, "calendars/"+id, url.Values{"start": {dates.ISO(from)}, "end": {dates.ISO(to)}}, nil)
	if err != nil {
		return nil, err
	}
	return readList[wireEvent](data)
}

// callService calls `domain.service`; data is the service data.
func (h client) callService(ctx context.Context, domain, service string, data any) error {
	for _, part := range [][2]string{{domain, "domain"}, {service, "service"}} {
		if !slugRe.MatchString(part[0]) || len(part[0]) > 100 {
			return invalidInput(part[1] + " name is not valid")
		}
	}
	answer, err := h.request(ctx, "services/"+domain+"/"+service, nil, data)
	if err != nil {
		return err
	}
	// A list of changed states, or an object with return_response.
	var value jsontext.Value
	if err := decodeJSON(answer, &value); err != nil {
		return shapeError(err)
	}
	if kind := value.Kind(); kind != jsontext.KindBeginArray && kind != jsontext.KindBeginObject {
		return badShape("")
	}
	return nil
}

// createEvent adds an event with the `calendar.create_event` service, which answers nothing: Home Assistant does not say
// which id the event got, so it is found again in the list of events.
func (h client) createEvent(ctx context.Context, calendar string, event haEventWrite) error {
	if err := checkEntityID(calendar, "calendar"); err != nil {
		return err
	}
	data := map[string]any{"entity_id": calendar, "summary": event.Summary, "description": event.Description}
	if event.Location != nil {
		data["location"] = *event.Location
	}
	if event.Start.DateTime != "" {
		data["start_date_time"], data["end_date_time"] = event.Start.DateTime, event.End.DateTime
	} else {
		data["start_date"], data["end_date"] = event.Start.Date, event.End.Date
	}
	return h.callService(ctx, "calendar", "create_event", data)
}

// updateEvent replaces an event. There is no service for it, only a command of the WebSocket API; a calendar that does
// not allow updates refuses it with bad_request.
func (h client) updateEvent(ctx context.Context, calendar, uid string, event haEventWrite) error {
	if err := checkEntityID(calendar, "calendar"); err != nil {
		return err
	}
	if err := checkEventUID(uid); err != nil {
		return err
	}
	location := ""
	if event.Location != nil {
		location = *event.Location
	}
	_, err := h.command(ctx, map[string]any{"type": "calendar/event/update", "entity_id": calendar, "uid": uid,
		"event": map[string]any{"dtstart": event.Start.Date + event.Start.DateTime, "dtend": event.End.Date + event.End.DateTime,
			"summary": event.Summary, "description": event.Description, "location": location}})
	return err
}

func (h client) deleteEvent(ctx context.Context, calendar, uid string) error {
	if err := checkEntityID(calendar, "calendar"); err != nil {
		return err
	}
	if err := checkEventUID(uid); err != nil {
		return err
	}
	_, err := h.command(ctx, map[string]any{"type": "calendar/event/delete", "entity_id": calendar, "uid": uid})
	return err
}

// sendNotification calls `notify.<service>`, e.g. mobile_app_example_phone.
func (h client) sendNotification(ctx context.Context, service string, payload any) error {
	return h.callService(ctx, "notify", service, payload)
}

// notifyServices are the names of the notify services, sorted.
func (h client) notifyServices(ctx context.Context) ([]string, error) {
	data, err := h.get(ctx, "services")
	if err != nil {
		return nil, err
	}
	domains, err := readList[wireServiceDomain](data)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, d := range domains {
		if d.Domain != "notify" {
			continue
		}
		for name := range d.Services {
			if slugRe.MatchString(name) {
				out = append(out, name)
			}
		}
	}
	slices.Sort(out)
	return out, nil
}

// The registries, which Home Assistant offers over WebSocket only.

func (h client) deviceRegistry(ctx context.Context) ([]haDevice, error) {
	return registry[wireDevice](ctx, h, "config/device_registry/list")
}

func (h client) areaRegistry(ctx context.Context) ([]haArea, error) {
	return registry[wireArea](ctx, h, "config/area_registry/list")
}

func (h client) floorRegistry(ctx context.Context) ([]haFloor, error) {
	return registry[wireFloor](ctx, h, "config/floor_registry/list")
}

func (h client) entityRegistry(ctx context.Context) ([]haEntry, error) {
	return registry[wireEntry](ctx, h, "config/entity_registry/list")
}

func registry[W shaped[T], T any](ctx context.Context, h client, command string) ([]T, error) {
	result, err := h.command(ctx, map[string]any{"type": command})
	if err != nil {
		return nil, err
	}
	return readList[W](result)
}

type wsMessage struct {
	Type    *string        `json:"type"`
	ID      *float64       `json:"id"`
	Success *bool          `json:"success"`
	Result  jsontext.Value `json:"result"`
	Error   *struct {
		Code *string `json:"code"`
	} `json:"error"`
}

const commandID = 1

// command runs one command over the WebSocket API: connect, authenticate, send, read the matching result, close. The
// socket is closed on every outcome, the deadline covers the whole exchange and the token only goes to the configured
// address. The result is the raw JSON, null for a command that answers nothing. A refusal is not_found (unknown entity),
// forbidden (the token may not) or bad_request (anything else; only the command's error code is kept, never its message).
func (h client) command(ctx context.Context, command map[string]any) (jsontext.Value, error) {
	if err := netguard.AssertHostAllowed(ctx, h.base, h.allowLoopback); err != nil {
		if _, refused := errors.AsType[*netguard.PolicyError](err); refused {
			return nil, failWith("blocked_host", "", err)
		}
		return nil, failWith("invalid_url", "", err)
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()

	failed := "the connection failed"
	if strings.HasPrefix(h.base, "https:") {
		failed += ", check the TLS certificate"
	}
	socket, _, err := websocket.Dial(ctx, h.base+"/api/websocket",
		&websocket.DialOptions{HTTPClient: netguard.Client(h.allowLoopback, h.insecureTLS)})
	if err != nil {
		if _, refused := errors.AsType[*netguard.PolicyError](err); refused {
			return nil, failWith("blocked_host", "", err)
		}
		if ctx.Err() != nil {
			return nil, failWith("timeout", "", err)
		}
		return nil, failWith("network", failed, err)
	}
	defer socket.Close(websocket.StatusNormalClosure, "")
	socket.SetReadLimit(maxWsBytes)

	authenticated := false
	broken := func(err error) error {
		switch {
		case ctx.Err() != nil:
			return failWith("timeout", "", err)
		case errors.Is(err, websocket.ErrMessageTooBig):
			return failWith("too_large", "", err)
		case websocket.CloseStatus(err) == -1 && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF):
			return failWith("network", failed, err)
		case authenticated:
			return failWith("network", "the connection was closed", err)
		}
		return failWith("network", "closed before authentication", err)
	}
	write := func(message any) error {
		text, err := json.Marshal(message, json.Deterministic(true))
		if err != nil {
			return err
		}
		if err := socket.Write(ctx, websocket.MessageText, text); err != nil {
			return broken(err)
		}
		return nil
	}

	for {
		kind, data, err := socket.Read(ctx)
		if err != nil {
			return nil, broken(err)
		}
		if kind != websocket.MessageText {
			return nil, failWith("invalid_response", "binary message", nil)
		}
		var message wsMessage
		if err := decodeJSON(data, &message); err != nil || message.Type == nil {
			return nil, failWith("invalid_response", "bad message", err)
		}
		switch *message.Type {
		case "auth_required":
			err = write(map[string]any{"type": "auth", "access_token": h.token})
		case "auth_invalid":
			return nil, fail("unauthorized")
		case "auth_ok":
			authenticated = true
			command["id"] = commandID
			err = write(command)
		case "result":
			if message.ID == nil || *message.ID != commandID {
				continue
			}
			if message.Success == nil || !*message.Success {
				return nil, commandFailure(message)
			}
			if message.Result == nil {
				return jsontext.Value("null"), nil
			}
			return message.Result, nil
		}
		if err != nil {
			return nil, err
		}
	}
}

func commandFailure(message wsMessage) error {
	code := ""
	if message.Error != nil && message.Error.Code != nil {
		code = *message.Error.Code
	}
	detail := ""
	if code != "" {
		detail = "command failed: " + code
	}
	switch code {
	case "unauthorized":
		return failWith("forbidden", detail, nil)
	case "not_found":
		return failWith("not_found", detail, nil)
	}
	return failWith("bad_request", detail, nil)
}
