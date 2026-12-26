package homeassistant

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
)

// retryPause is the wait before the first retry; it doubles. Tests lower it.
var retryPause = 300 * time.Millisecond

const (
	maxRetries = 2
	// Calendars are asked for their state this many at a time.
	pickerParallel = 5
)

// retrying runs f again after a failure that may pass by itself. Only for calls that are harmless to repeat: reads, and
// writes that set the same state.
func retrying[T any](ctx context.Context, f func() (T, error)) (T, error) {
	for attempt := 0; ; attempt++ {
		out, err := f()
		if err == nil || attempt >= maxRetries || !hasCode(err, "timeout") && !hasCode(err, "network") && !hasCode(err, "server") {
			return out, err
		}
		select {
		case <-ctx.Done():
			return out, err
		case <-time.After(retryPause << attempt):
		}
	}
}

// Home Assistant refuses an event shorter than a second.
const minEventMS = 1000

// haEventWrite is an event to write. Dates have an exclusive end; times are wall-clock time in Home Assistant's own zone,
// without an offset: both ends then need none in common, which an event across the night the clocks change would not have.
type haEventWrite struct {
	Summary     string  `json:"summary"`
	Description string  `json:"description"`
	Location    *string `json:"location"`
	Start       haTime  `json:"start"`
	End         haTime  `json:"end"`
}

// localDateTime is the wall-clock time at an instant in the zone, `2026-06-20T08:00:00`.
func localDateTime(zone string, ms int64) string {
	location, err := dates.Zone(zone)
	if err != nil {
		panic(err)
	}
	return time.UnixMilli(ms).In(location).Format("2006-01-02T15:04:05")
}

// eventDescription is the item's lines, a link into the app when its address is known, and the marker line that lets the
// event be found again. Notes and secrets never get here: an item has none.
func eventDescription(item core.CalendarItem, appURL string) string {
	lines := []string{}
	if text := js.Trim(item.Description); text != "" {
		lines = append(lines, text)
	}
	if appURL != "" {
		lines = append(lines, appURL+item.Path)
	}
	if len(lines) > 0 {
		lines = append(lines, "")
	}
	return strings.Join(append(lines, core.MarkerLine(item.Ref)), "\n")
}

// toEvent is the item as Home Assistant takes it: all-day items keep their dates, timed ones become the wall-clock time
// in Home Assistant's zone, which is where it reads a time without an offset.
func toEvent(item core.CalendarItem, zone, appURL string) haEventWrite {
	out := haEventWrite{Summary: item.Summary, Description: eventDescription(item, appURL), Location: item.Location}
	if item.When.AllDay {
		out.Start, out.End = haTime{Date: item.When.StartDate}, haTime{Date: item.When.EndDate}
		return out
	}
	start := item.When.StartsAt
	end := max(item.When.EndsAt, start+minEventMS)
	startWall := localDateTime(zone, start)
	// Home Assistant takes the first of two readings when the clocks go back and measures how long an event lasts on the
	// clock. An event that starts in the first pass of that hour and ends in the second would read as ending at or before
	// its start and be refused: its end is then the start plus its length, on the clock.
	endWall := localDateTime(zone, end)
	if endWall <= startWall {
		wall, _ := parseDateTime(startWall)
		endWall = localDateTime("UTC", wall+end-start)
	}
	out.Start, out.End = haTime{DateTime: startWall}, haTime{DateTime: endWall}
	return out
}

// toRemoteEvent is what the core needs of an event: its id and our marker, if it has one.
func toRemoteEvent(e haEvent) core.RemoteEvent {
	out := core.RemoteEvent{}
	if e.UID != nil && *e.UID != "" {
		out.UID = e.UID
	}
	if e.Description != nil {
		if ref := core.ParseMarker(*e.Description); ref != "" {
			out.Ref = &ref
		}
	}
	return out
}

// features are the bits of supported_features of a calendar entity; anything but a whole number is none.
func features(attributes map[string]any) int64 {
	value, ok := attributes["supported_features"].(float64)
	if !ok || value < 0 || value != float64(int64(value)) {
		return 0
	}
	return int64(value)
}

// capabilitiesOf: create is 1, delete 2, update 4. Home Assistant keeps no reminders on its events.
func capabilitiesOf(features int64) contract.CalendarCapabilities {
	return contract.CalendarCapabilities{Create: features&1 != 0, Delete: features&2 != 0, Update: features&4 != 0}
}

func nameOf(s haState, fallback string) string {
	if friendly, ok := s.Attributes["friendly_name"].(string); ok && friendly != "" {
		return friendly
	}
	return fallback
}

// calendarProvider is Home Assistant as a calendar system: the calendar is an entity of the calendar domain. It has a
// service for creating events only; changing and deleting are WebSocket commands.
type calendarProvider struct{}

// Fingerprint is the address the link in a description points to: when it changes, the events are written again.
func (calendarProvider) Fingerprint(config map[string]any) string { return appURLOf(config) }

func (calendarProvider) ListCalendars(ctx context.Context, connection core.ResolvedConnection) ([]contract.ExternalCalendar, error) {
	h, err := clientFor(connection)
	if err != nil {
		return nil, err
	}
	list, err := retrying(ctx, func() ([]haCalendar, error) { return h.calendars(ctx) })
	if err != nil {
		return nil, err
	}
	out := make([]contract.ExternalCalendar, len(list))
	failed := make([]error, len(list))
	for first := 0; first < len(list); first += pickerParallel {
		var reading sync.WaitGroup
		last := min(first+pickerParallel, len(list))
		for i := first; i < last; i++ {
			reading.Go(func() {
				state, err := retrying(ctx, func() (haState, error) { return h.state(ctx, list[i].EntityID) })
				// A calendar in the list without a state has nothing it can be asked to do.
				if err != nil && !hasCode(err, "not_found") {
					failed[i] = err
					return
				}
				capabilities := capabilitiesOf(features(state.Attributes))
				out[i] = contract.ExternalCalendar{ID: list[i].EntityID, Name: list[i].Name, Capabilities: &capabilities}
			})
		}
		reading.Wait()
		if err := cmp.Or(failed[first:last]...); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (calendarProvider) Open(ctx context.Context, connection core.ResolvedConnection, calendarID string) (core.CalendarSession, error) {
	if !entityIDRe.MatchString(calendarID) || !strings.HasPrefix(calendarID, "calendar.") {
		return nil, fail("not_found")
	}
	h, err := clientFor(connection)
	if err != nil {
		return nil, err
	}
	var config haConfig
	var configErr error
	var reading sync.WaitGroup
	reading.Go(func() {
		config, configErr = retrying(ctx, func() (haConfig, error) { return h.config(ctx) })
	})
	state, err := retrying(ctx, func() (haState, error) { return h.state(ctx, calendarID) })
	reading.Wait()
	if configErr != nil {
		return nil, configErr
	}
	if err != nil {
		return nil, err
	}
	if _, err := dates.Zone(config.TimeZone); err != nil {
		return nil, failWith("invalid_response", "unknown time zone", err)
	}
	return &calendarSession{client: h, id: calendarID, name: nameOf(state, calendarID), zone: config.TimeZone,
		appURL: appURLOf(connection.Config), capabilities: capabilitiesOf(features(state.Attributes))}, nil
}

type calendarSession struct {
	client                 client
	id, name, zone, appURL string
	capabilities           contract.CalendarCapabilities
	// listed is the span of the events read last: where an event that a change did not find is looked for.
	listed *[2]int64
}

func (s *calendarSession) Name() string                                { return s.name }
func (s *calendarSession) Capabilities() contract.CalendarCapabilities { return s.capabilities }

func (s *calendarSession) read(ctx context.Context, from, to int64) ([]haEvent, error) {
	return retrying(ctx, func() ([]haEvent, error) { return s.client.events(ctx, s.id, from, to) })
}

func (s *calendarSession) ListEvents(ctx context.Context, from, to int64) ([]core.RemoteEvent, error) {
	s.listed = &[2]int64{from, to}
	events, err := s.read(ctx, from, to)
	if err != nil {
		return nil, err
	}
	out := make([]core.RemoteEvent, len(events))
	for i, e := range events {
		out[i] = toRemoteEvent(e)
	}
	return out, nil
}

// Create is not repeated after a timeout: the event may have been written, and a second one would be a duplicate.
func (s *calendarSession) Create(ctx context.Context, item core.CalendarItem) (*string, error) {
	return nil, s.client.createEvent(ctx, s.id, toEvent(item, s.zone, s.appURL))
}

func (s *calendarSession) Update(ctx context.Context, uid string, item core.CalendarItem) error {
	_, err := retrying(ctx, func() (struct{}, error) {
		return struct{}{}, s.client.updateEvent(ctx, s.id, uid, toEvent(item, s.zone, s.appURL))
	})
	return s.settle(ctx, uid, err)
}

func (s *calendarSession) Delete(ctx context.Context, uid string) error {
	return s.settle(ctx, uid, s.client.deleteEvent(ctx, s.id, uid))
}

// settle: Home Assistant answers a change or a delete of an event it does not know as it answers every other refusal of
// that command, with a message that differs per calendar, so "gone" cannot be told from the code. The events read last
// settle it: if the id is not among them the event is gone (not_found, which the core takes for what a delete wants),
// else the refusal stands.
func (s *calendarSession) settle(ctx context.Context, uid string, refusal error) error {
	if !hasCode(refusal, "bad_request") || s.listed == nil {
		return refusal
	}
	events, err := s.read(ctx, s.listed[0], s.listed[1])
	if err != nil {
		return err
	}
	if slices.ContainsFunc(events, func(e haEvent) bool { return e.UID != nil && *e.UID == uid }) {
		return refusal
	}
	return failWith("not_found", "the event is gone", refusal)
}
