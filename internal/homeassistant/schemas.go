package homeassistant

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart/internal/dates"
)

// What Home Assistant answers, checked: only the fields that are used are kept, so latitude, identifiers and the like
// never get past this file.

var (
	entityIDRe = regexp.MustCompile(`^[a-z0-9_]+\.[a-z0-9_]+$`)
	slugRe     = regexp.MustCompile(`^[a-z0-9_]+$`)
)

type haConfig struct {
	Version, TimeZone, LocationName string
}

type haState struct {
	EntityID, State string
	Attributes      map[string]any
	LastChanged     string
}

// haTime is the start or end of an event: a date for an all-day one, else a date and time.
type haTime struct {
	Date     string `json:"date,omitzero"`
	DateTime string `json:"dateTime,omitzero"`
}

type haEvent struct {
	Summary     string  `json:"summary"`
	Start       haTime  `json:"start"`
	End         *haTime `json:"end"`
	Description *string `json:"description"`
	Location    *string `json:"location"`
	UID         *string `json:"uid"`
}

type haCalendar struct{ EntityID, Name string }

type haDevice struct {
	ID                                            string
	Name, NameByUser, Manufacturer, Model, AreaID *string
	Disabled                                      bool
}

type haArea struct {
	AreaID, Name string
	FloorID      *string
}

type haFloor struct {
	FloorID, Name string
	Level         *float64
}

type haEntry struct {
	EntityID         string
	DeviceID, AreaID *string
}

// shaped is the answer as it comes: check gives what is used of it, or the name of the first field that is not as it has
// to be.
type shaped[T any] interface{ check() (T, string) }

type wireConfig struct {
	Version      *string `json:"version"`
	TimeZone     *string `json:"time_zone"`
	LocationName *string `json:"location_name"`
}

func (w wireConfig) check() (haConfig, string) {
	switch {
	case w.Version == nil || *w.Version == "":
		return haConfig{}, "version"
	case w.TimeZone == nil || *w.TimeZone == "":
		return haConfig{}, "time_zone"
	case w.LocationName == nil:
		return haConfig{}, "location_name"
	}
	return haConfig{*w.Version, *w.TimeZone, *w.LocationName}, ""
}

type wireState struct {
	EntityID    *string        `json:"entity_id"`
	State       *string        `json:"state"`
	Attributes  map[string]any `json:"attributes"`
	LastChanged *string        `json:"last_changed"`
	LastUpdated *string        `json:"last_updated"`
}

func (w wireState) check() (haState, string) {
	switch {
	case w.EntityID == nil || !entityIDRe.MatchString(*w.EntityID):
		return haState{}, "entity_id"
	case w.State == nil:
		return haState{}, "state"
	case w.LastChanged == nil:
		return haState{}, "last_changed"
	}
	return haState{*w.EntityID, *w.State, w.Attributes, *w.LastChanged}, ""
}

type wireTime struct {
	Date     *string `json:"date"`
	DateTime *string `json:"dateTime"`
}

func (w wireTime) check() (haTime, bool) {
	if w.Date != nil && dates.IsValid(*w.Date) {
		return haTime{Date: *w.Date}, true
	}
	if w.DateTime != nil {
		if _, ok := parseDateTime(*w.DateTime); ok {
			return haTime{DateTime: *w.DateTime}, true
		}
	}
	return haTime{}, false
}

var dateTimeLayouts = []string{time.RFC3339Nano, "2006-01-02T15:04:05Z0700", "2006-01-02T15:04:05.999999999",
	"2006-01-02T15:04", "2006-01-02 15:04:05.999999999Z07:00", "2006-01-02 15:04:05.999999999", "2006-01-02"}

// parseDateTime reads an ISO 8601 time as milliseconds since the epoch.
func parseDateTime(s string) (int64, bool) {
	for _, layout := range dateTimeLayouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli(), true
		}
	}
	return 0, false
}

type wireEvent struct {
	Summary     *string   `json:"summary"`
	Start       *wireTime `json:"start"`
	End         *wireTime `json:"end"`
	Description *string   `json:"description"`
	Location    *string   `json:"location"`
	UID         *string   `json:"uid"`
}

func (w wireEvent) check() (haEvent, string) {
	out := haEvent{Description: w.Description, Location: w.Location, UID: w.UID}
	if w.Summary != nil {
		out.Summary = *w.Summary
	}
	if w.Start == nil {
		return out, "start"
	}
	start, ok := w.Start.check()
	if !ok {
		return out, "start"
	}
	out.Start = start
	if w.End != nil {
		end, ok := w.End.check()
		if !ok {
			return out, "end"
		}
		out.End = &end
	}
	return out, ""
}

type wireCalendar struct {
	EntityID *string `json:"entity_id"`
	Name     *string `json:"name"`
}

func (w wireCalendar) check() (haCalendar, string) {
	if w.EntityID == nil || !entityIDRe.MatchString(*w.EntityID) {
		return haCalendar{}, "entity_id"
	}
	if w.Name != nil {
		return haCalendar{*w.EntityID, *w.Name}, ""
	}
	return haCalendar{*w.EntityID, *w.EntityID}, ""
}

type haServiceDomain struct {
	Domain   string
	Services map[string]any
}

type wireServiceDomain struct {
	Domain   *string        `json:"domain"`
	Services map[string]any `json:"services"`
}

func (w wireServiceDomain) check() (haServiceDomain, string) {
	switch {
	case w.Domain == nil:
		return haServiceDomain{}, "domain"
	case w.Services == nil:
		return haServiceDomain{}, "services"
	}
	return haServiceDomain{*w.Domain, w.Services}, ""
}

type wireDevice struct {
	ID           *string `json:"id"`
	Name         *string `json:"name"`
	NameByUser   *string `json:"name_by_user"`
	Manufacturer *string `json:"manufacturer"`
	Model        *string `json:"model"`
	AreaID       *string `json:"area_id"`
	DisabledBy   *string `json:"disabled_by"`
}

func (w wireDevice) check() (haDevice, string) {
	if w.ID == nil {
		return haDevice{}, "id"
	}
	return haDevice{*w.ID, w.Name, w.NameByUser, w.Manufacturer, w.Model, w.AreaID, w.DisabledBy != nil}, ""
}

type wireArea struct {
	AreaID  *string `json:"area_id"`
	Name    *string `json:"name"`
	FloorID *string `json:"floor_id"`
}

func (w wireArea) check() (haArea, string) {
	switch {
	case w.AreaID == nil:
		return haArea{}, "area_id"
	case w.Name == nil:
		return haArea{}, "name"
	}
	return haArea{*w.AreaID, *w.Name, w.FloorID}, ""
}

type wireFloor struct {
	FloorID *string  `json:"floor_id"`
	Name    *string  `json:"name"`
	Level   *float64 `json:"level"`
}

func (w wireFloor) check() (haFloor, string) {
	switch {
	case w.FloorID == nil:
		return haFloor{}, "floor_id"
	case w.Name == nil:
		return haFloor{}, "name"
	}
	return haFloor{*w.FloorID, *w.Name, w.Level}, ""
}

type wireEntry struct {
	EntityID     *string `json:"entity_id"`
	Name         *string `json:"name"`
	OriginalName *string `json:"original_name"`
	Platform     *string `json:"platform"`
	DeviceID     *string `json:"device_id"`
	AreaID       *string `json:"area_id"`
	DisabledBy   *string `json:"disabled_by"`
	HiddenBy     *string `json:"hidden_by"`
}

func (w wireEntry) check() (haEntry, string) {
	if w.EntityID == nil || !entityIDRe.MatchString(*w.EntityID) {
		return haEntry{}, "entity_id"
	}
	return haEntry{*w.EntityID, w.DeviceID, w.AreaID}, ""
}

// JavaScript reads what Go would refuse: a name twice (the last counts) and bytes that are no UTF-8.
var asJavaScript = []json.Options{jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true)}

func decodeJSON(data []byte, into any) error { return json.Unmarshal(data, into, asJavaScript...) }

func badShape(path string) error {
	if path == "" {
		return failWith("invalid_response", "unexpected shape", nil)
	}
	return failWith("invalid_response", "unexpected shape at "+path, nil)
}

// shapeError is what decoding into a wire type made of a value that does not fit it.
func shapeError(err error) error {
	if semantic, ok := errors.AsType[*json.SemanticError](err); ok {
		return badShape(strings.ReplaceAll(strings.TrimPrefix(string(semantic.JSONPointer), "/"), "/", "."))
	}
	return failWith("invalid_response", "not JSON", err)
}

func readOne[W shaped[T], T any](data []byte) (out T, err error) {
	var wire W
	if err := decodeJSON(data, &wire); err != nil {
		return out, shapeError(err)
	}
	out, field := wire.check()
	if field != "" {
		return out, badShape(field)
	}
	return out, nil
}

func readList[W shaped[T], T any](data []byte) ([]T, error) {
	var wire []W
	if err := decodeJSON(data, &wire); err != nil {
		return nil, shapeError(err)
	}
	if wire == nil {
		return nil, badShape("")
	}
	out := make([]T, len(wire))
	for i, w := range wire {
		value, field := w.check()
		if field != "" {
			return nil, badShape(strconv.Itoa(i) + "." + field)
		}
		out[i] = value
	}
	return out, nil
}
