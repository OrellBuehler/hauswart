package homeassistant

import (
	"context"
	"encoding/json/v2"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const fakeToken = "test-token"

type object = map[string]any

// fakeHA is a Home Assistant as far as the tests need one (the counterpart of fake-server.ts).
type fakeHA struct {
	url string

	mu       sync.Mutex
	timeZone string
	states   []object
	// events by calendar entity, with the features each has.
	events   map[string][]object
	features map[string]int
	// registries by command name; one that is missing is an unknown command.
	registries map[string]any
	// wsMode: "" behaves; silent, no-reply, drop, command-error, bad-result and huge-result do not.
	wsMode string
	// fails are the statuses the next requests whose path contains the key get.
	fails map[string][]int
	// commandFails are the error codes the next commands of a type are refused with.
	commandFails map[string][]string
	requests     []string
	commands     []object
	services     []object
	made         int
}

func newFakeHA(t *testing.T) *fakeHA {
	f := &fakeHA{timeZone: "Europe/Zurich", events: map[string][]object{}, features: map[string]int{},
		registries: map[string]any{}, fails: map[string][]int{}, commandFails: map[string][]string{}}
	server := httptest.NewServer(f)
	t.Cleanup(server.Close)
	f.url = server.URL
	return f
}

func (f *fakeHA) setState(entity, state string, attributes object) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.states = slices.DeleteFunc(f.states, func(s object) bool { return s["entity_id"] == entity })
	if attributes == nil {
		attributes = object{}
	}
	f.states = append(f.states, object{"entity_id": entity, "state": state, "attributes": attributes,
		"last_changed": "2026-06-15T08:00:00+00:00", "last_updated": "2026-06-15T08:00:00+00:00"})
}

func (f *fakeHA) addCalendar(entity string, features int, events ...object) {
	f.mu.Lock()
	f.features[entity], f.events[entity] = features, events
	f.mu.Unlock()
	f.setState(entity, "off", object{"friendly_name": "Name of " + entity, "supported_features": features})
}

func (f *fakeHA) seen(prefix string) (n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, r := range f.requests {
		if strings.HasPrefix(r, prefix) {
			n++
		}
	}
	return n
}

func answer(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.MarshalWrite(w, body)
}

func (f *fakeHA) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api/websocket" {
		f.socket(w, r)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, r.Method+" "+r.URL.Path)
	if r.Header.Get("Authorization") != "Bearer "+fakeToken {
		answer(w, http.StatusUnauthorized, object{})
		return
	}
	for part, statuses := range f.fails {
		if strings.Contains(r.URL.Path, part) && len(statuses) > 0 {
			f.fails[part] = statuses[1:]
			if statuses[0] == http.StatusMovedPermanently {
				w.Header().Set("Location", "https://elsewhere.invalid/")
			}
			answer(w, statuses[0], object{})
			return
		}
	}
	path := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/"), "/")
	switch {
	case path[0] == "config":
		answer(w, http.StatusOK, object{"version": "2026.1.0", "time_zone": f.timeZone, "location_name": "Example Home",
			"latitude": 12.3456, "components": []string{"api"}})
	case path[0] == "states" && len(path) == 1:
		answer(w, http.StatusOK, f.states)
	case path[0] == "states":
		if i := slices.IndexFunc(f.states, func(s object) bool { return s["entity_id"] == path[1] }); i >= 0 {
			answer(w, http.StatusOK, f.states[i])
			return
		}
		answer(w, http.StatusNotFound, object{})
	case path[0] == "calendars" && len(path) == 1:
		out := []object{}
		for _, id := range slices.Sorted(maps.Keys(f.events)) {
			out = append(out, object{"entity_id": id, "name": "Name of " + id})
		}
		answer(w, http.StatusOK, out)
	case path[0] == "calendars":
		events, there := f.events[path[1]]
		if !there {
			answer(w, http.StatusNotFound, object{})
			return
		}
		answer(w, http.StatusOK, append([]object{}, events...))
	case path[0] == "services" && len(path) == 1:
		answer(w, http.StatusOK, []object{
			{"domain": "notify", "services": object{"notify": object{}, "mobile_app_example_phone": object{}}},
			{"domain": "light", "services": object{"turn_on": object{}}},
		})
	case path[0] == "services" && r.Method == http.MethodPost && len(path) == 3:
		body, _ := io.ReadAll(r.Body)
		data := object{}
		if err := json.Unmarshal(body, &data); err != nil {
			answer(w, http.StatusBadRequest, object{})
			return
		}
		f.services = append(f.services, object{"service": path[1] + "." + path[2], "data": data})
		switch {
		case path[1] == "notify" && path[2] == "mobile_app_example_phone":
			answer(w, http.StatusOK, []object{})
		case path[1] == "calendar" && path[2] == "create_event" && f.create(data):
			answer(w, http.StatusOK, []object{})
		default:
			answer(w, http.StatusBadRequest, object{})
		}
	default:
		answer(w, http.StatusNotFound, object{})
	}
}

// create stores an event as the calendar component would take it from the service.
func (f *fakeHA) create(data object) bool {
	entity, _ := data["entity_id"].(string)
	event := object{"summary": data["summary"], "description": data["description"]}
	if location, ok := data["location"]; ok {
		event["location"] = location
	}
	if start, ok := data["start_date"]; ok {
		event["start"], event["end"] = object{"date": start}, object{"date": data["end_date"]}
	} else {
		event["start"] = object{"dateTime": data["start_date_time"]}
		event["end"] = object{"dateTime": data["end_date_time"]}
	}
	if f.features[entity]&1 == 0 {
		return false
	}
	f.made++
	event["uid"] = "uid-" + strconv.Itoa(f.made)
	f.events[entity] = append(f.events[entity], event)
	return true
}

func (f *fakeHA) socket(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	mode := f.wsMode
	f.requests = append(f.requests, "WS "+r.URL.Path)
	f.mu.Unlock()
	if mode == "no-endpoint" {
		answer(w, http.StatusNotFound, object{})
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	// A client that gave up closes the connection; this only ends a handler whose test went wrong.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	send := func(message object) {
		text, _ := json.Marshal(message)
		_ = conn.Write(ctx, websocket.MessageText, text)
	}
	receive := func() (object, bool) {
		_, text, err := conn.Read(ctx)
		if err != nil {
			return nil, false
		}
		message := object{}
		if json.Unmarshal(text, &message) != nil {
			return nil, false
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		f.commands = append(f.commands, message)
		return message, true
	}
	if mode == "silent" {
		receive()
		return
	}
	send(object{"type": "auth_required"})
	auth, ok := receive()
	if !ok {
		return
	}
	if auth["access_token"] != fakeToken {
		send(object{"type": "auth_invalid"})
		return
	}
	send(object{"type": "auth_ok"})
	command, ok := receive()
	if !ok {
		return
	}
	reply := func(result any) {
		send(object{"id": command["id"], "type": "result", "success": true, "result": result})
	}
	refuse := func(code string) {
		send(object{"id": command["id"], "type": "result", "success": false, "error": object{"code": code}})
	}
	switch mode {
	case "no-reply":
		receive()
	case "drop":
		return
	case "command-error":
		refuse("unknown_command")
	case "bad-result":
		reply(object{"not": "a list"})
	case "huge-result":
		reply([]object{{"area_id": "x", "name": strings.Repeat("y", 100_000)}})
	default:
		f.command(command, reply, refuse)
	}
	// The client closes; reading answers its close frame.
	_, _, _ = conn.Read(ctx)
}

func (f *fakeHA) command(command object, reply func(any), refuse func(string)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	kind, _ := command["type"].(string)
	if codes := f.commandFails[kind]; len(codes) > 0 {
		f.commandFails[kind] = codes[1:]
		refuse(codes[0])
		return
	}
	entity, _ := command["entity_id"].(string)
	switch kind {
	case "calendar/event/update", "calendar/event/delete":
		at := slices.IndexFunc(f.events[entity], func(e object) bool { return e["uid"] == command["uid"] })
		if at < 0 {
			refuse("failed")
			return
		}
		if kind == "calendar/event/delete" {
			f.events[entity] = slices.Delete(f.events[entity], at, at+1)
		} else {
			change, _ := command["event"].(object)
			event := f.events[entity][at]
			event["summary"], event["description"] = change["summary"], change["description"]
			for _, side := range [][2]string{{"dtstart", "start"}, {"dtend", "end"}} {
				text, _ := change[side[0]].(string)
				key := "dateTime"
				if len(text) == len("2026-06-20") {
					key = "date"
				}
				event[side[1]] = object{key: text}
			}
		}
		reply(nil)
	default:
		list, there := f.registries[kind]
		if !there {
			refuse("unknown_command")
			return
		}
		reply(list)
	}
}
