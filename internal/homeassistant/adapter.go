package homeassistant

import (
	"cmp"
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/netguard"
)

// The setting of this kind is appUrl: the public address of this app as phones reach it (links in notifications).

func appURLSetting(config map[string]any) (string, bool) {
	value, given := config["appUrl"]
	if !given {
		return "", true
	}
	text, ok := value.(string)
	text = js.Trim(text)
	return text, ok && js.Len(text) <= 500
}

func normalizeAppURL(value string) (string, error) {
	invalid := func(message string) error { return &core.IntegrationError{Code: "invalid_input", Message: message} }
	u, ok := netguard.ParseURL(value)
	if !ok {
		return "", invalid("The app address must be a valid http:// or https:// address.")
	}
	if u.Scheme != "http" && u.Scheme != "https" || u.User != nil && u.User.String() != "" {
		return "", invalid("The app address must be a valid http:// or https:// address without credentials.")
	}
	return u.Scheme + "://" + u.Host + strings.TrimRight(u.EscapedPath(), "/"), nil
}

// appURLOf is the address links point to: the setting, else ORIGIN, else "" for none.
func appURLOf(config map[string]any) string {
	configured, ok := appURLSetting(config)
	if !ok {
		configured = ""
	}
	value := cmp.Or(configured, js.Trim(os.Getenv("ORIGIN")))
	if value == "" {
		return ""
	}
	address, err := normalizeAppURL(value)
	if err != nil {
		return ""
	}
	return address
}

// validate normalises the address and keeps only the known settings.
func validate(baseURL string, config map[string]any) (string, map[string]any, error) {
	baseURL, err := normalizeBaseURL(baseURL)
	if err != nil {
		return "", nil, err
	}
	appURL, ok := appURLSetting(config)
	if !ok {
		return "", nil, &core.IntegrationError{Code: "invalid_input", Message: "The settings are not valid."}
	}
	settings := map[string]any{}
	if appURL != "" {
		if settings["appUrl"], err = normalizeAppURL(appURL); err != nil {
			return "", nil, err
		}
	}
	return baseURL, settings, nil
}

func test(ctx context.Context, connection core.ResolvedConnection) core.ConnectionTestResult {
	h, err := clientFor(connection)
	var config haConfig
	if err == nil {
		config, err = h.config(ctx)
	}
	if err != nil {
		failure, ok := errors.AsType[*core.IntegrationError](err)
		if !ok {
			logs.Error("homeassistant.unexpected", err)
			failure = &core.IntegrationError{Code: errorCode(err), Message: "An unexpected error occurred."}
		}
		return core.ConnectionTestResult{Error: failure}
	}
	return core.ConnectionTestResult{OK: true, Info: map[string]any{
		"version": config.Version, "timeZone": config.TimeZone, "locationName": config.LocationName}}
}

// operation is a read-only question of the UI, asked over the connection's client.
func operation(f func(ctx context.Context, c *app.Ctx, h client, connection core.ResolvedConnection, query map[string]string) (any, error)) core.IntegrationOperation {
	return func(ctx context.Context, c *app.Ctx, connection core.ResolvedConnection, query map[string]string) (any, error) {
		h, err := clientFor(connection)
		if err != nil {
			return nil, err
		}
		return f(ctx, c, h, connection, query)
	}
}

// both runs two calls at once and gives the first error in the order they are named.
func both[A, B any](a func() (A, error), b func() (B, error)) (A, B, error) {
	var first A
	var firstErr error
	var reading sync.WaitGroup
	reading.Go(func() { first, firstErr = a() })
	second, secondErr := b()
	reading.Wait()
	return first, second, cmp.Or(firstErr, secondErr)
}

const entityCacheMS = 30_000

type cachedEntities struct {
	at    int64
	items []contract.ExternalEntity
}

var entityCache = struct {
	sync.Mutex
	byConnection map[string]cachedEntities
}{byConnection: map[string]cachedEntities{}}

// clearEntityCache forgets the cached entity lists (a connection changed).
func clearEntityCache() {
	entityCache.Lock()
	defer entityCache.Unlock()
	clear(entityCache.byConnection)
}

// areaNames is the area of each entity: its own, else that of its device. Area lookups are a convenience: a system that
// refuses the registry commands still gets its entities listed.
func areaNames(ctx context.Context, h client) map[string]string {
	var entries []haEntry
	var devices []haDevice
	var areas []haArea
	var failed [3]error
	var reading sync.WaitGroup
	reading.Go(func() { entries, failed[0] = h.entityRegistry(ctx) })
	reading.Go(func() { devices, failed[1] = h.deviceRegistry(ctx) })
	areas, failed[2] = h.areaRegistry(ctx)
	reading.Wait()
	names := map[string]string{}
	if err := cmp.Or(failed[:]...); err != nil {
		logs.Warn("homeassistant: area lookup unavailable", "code", errorCode(err))
		return names
	}
	areaName := map[string]string{}
	for _, a := range areas {
		areaName[a.AreaID] = a.Name
	}
	deviceArea := map[string]*string{}
	for _, d := range devices {
		deviceArea[d.ID] = d.AreaID
	}
	for _, e := range entries {
		area := e.AreaID
		if area == nil && e.DeviceID != nil {
			area = deviceArea[*e.DeviceID]
		}
		if area != nil && areaName[*area] != "" {
			names[e.EntityID] = areaName[*area]
		}
	}
	return names
}

func describeEntity(s haState, areas map[string]string) contract.ExternalEntity {
	domain, _, _ := strings.Cut(s.EntityID, ".")
	out := contract.ExternalEntity{ID: s.EntityID, Domain: domain, Name: nameOf(s, s.EntityID), State: s.State}
	if unit, ok := s.Attributes["unit_of_measurement"].(string); ok && unit != "" {
		out.Unit = &unit
	}
	if area, ok := areas[s.EntityID]; ok {
		out.Area = &area
	}
	return out
}

func allEntities(ctx context.Context, h client, connectionID string, now int64) ([]contract.ExternalEntity, error) {
	entityCache.Lock()
	cached, ok := entityCache.byConnection[connectionID]
	entityCache.Unlock()
	if ok && now-cached.at < entityCacheMS {
		return cached.items, nil
	}
	states, areas, err := both(
		func() ([]haState, error) { return h.states(ctx) },
		func() (map[string]string, error) { return areaNames(ctx, h), nil })
	if err != nil {
		return nil, err
	}
	items := make([]contract.ExternalEntity, len(states))
	for i, s := range states {
		items[i] = describeEntity(s, areas)
	}
	slices.SortStableFunc(items, func(a, b contract.ExternalEntity) int { return collate.Compare(a.ID, b.ID) })
	entityCache.Lock()
	defer entityCache.Unlock()
	entityCache.byConnection[connectionID] = cachedEntities{now, items}
	return items, nil
}

func entities(ctx context.Context, c *app.Ctx, h client, connection core.ResolvedConnection, query map[string]string) (any, error) {
	all, err := allEntities(ctx, h, connection.ID, c.Now)
	if err != nil {
		return nil, err
	}
	q, domain := strings.ToLower(query["q"]), query["domain"]
	limit := 50
	if n, ok := js.Number(query["limit"]); ok && n != 0 {
		limit = 200
		if n < 200 {
			limit = int(max(1, n))
		}
	}
	matches := []contract.ExternalEntity{}
	for _, e := range all {
		if (domain == "" || e.Domain == domain) &&
			(q == "" || strings.Contains(strings.ToLower(e.ID), q) || strings.Contains(strings.ToLower(e.Name), q)) {
			matches = append(matches, e)
		}
	}
	return contract.ListEntitiesResponse{Items: matches[:min(len(matches), limit)],
		Total: int64(len(matches))}, nil
}

func notifyServices(ctx context.Context, _ *app.Ctx, h client, _ core.ResolvedConnection, _ map[string]string) (any, error) {
	names, err := h.notifyServices(ctx)
	if err != nil {
		return nil, err
	}
	return contract.ListNotifyServicesResponse{Items: names}, nil
}

// calendars with what each allows: the same answer a calendar target is made from.
func calendars(ctx context.Context, _ *app.Ctx, _ client, connection core.ResolvedConnection, _ map[string]string) (any, error) {
	items, err := calendarProvider{}.ListCalendars(ctx, connection)
	if err != nil {
		return nil, err
	}
	return contract.ListCalendarsResponse{Items: items}, nil
}

// areas are every area with the name of its floor, ordered by floor level, then name; the core adds the rooms. Floors are
// optional (Home Assistant before 2024.4 has none): areas are listed without them rather than not at all.
func areas(ctx context.Context, _ *app.Ctx, h client, _ core.ResolvedConnection, _ map[string]string) (any, error) {
	list, floors, err := both(
		func() ([]haArea, error) { return h.areaRegistry(ctx) },
		func() (map[string]haFloor, error) {
			byID := map[string]haFloor{}
			floors, err := h.floorRegistry(ctx)
			if err != nil {
				logs.Warn("homeassistant: floor lookup unavailable", "code", errorCode(err))
				return byID, nil
			}
			for _, f := range floors {
				byID[f.FloorID] = f
			}
			return byID, nil
		})
	if err != nil {
		return nil, err
	}
	level := func(a haArea) float64 {
		if a.FloorID != nil {
			if l := floors[*a.FloorID].Level; l != nil {
				return *l
			}
		}
		return 1<<53 - 1
	}
	slices.SortStableFunc(list, func(a, b haArea) int {
		return cmp.Or(cmp.Compare(level(a), level(b)), collate.Compare(a.Name, b.Name))
	})
	items := make([]contract.ProviderArea, len(list))
	for i, a := range list {
		items[i] = contract.ProviderArea{ID: a.AreaID, Name: a.Name}
		if a.FloorID != nil {
			if f, ok := floors[*a.FloorID]; ok {
				items[i].Floor = &f.Name
			}
		}
	}
	return items, nil
}

type assetName struct {
	Name           string
	Model          *string
	ExternalSource *string
	ExternalRef    *string
}

func normal(value *string) string {
	if value == nil {
		return ""
	}
	return strings.ToLower(js.Trim(*value))
}

// deviceIsKnown says whether an asset already stands for a device: the same external reference, the same name, or the
// same model with a name that contains the other (a second identical device is not hidden by a first one that has a
// different name).
func deviceIsKnown(device contract.ExternalDevice, asset assetName) bool {
	if asset.ExternalSource != nil && *asset.ExternalSource == kind && asset.ExternalRef != nil && *asset.ExternalRef == device.ID {
		return true
	}
	deviceName, name := normal(&device.Name), normal(&asset.Name)
	if deviceName != "" && deviceName == name {
		return true
	}
	return normal(device.Model) != "" && normal(device.Model) == normal(asset.Model) && deviceName != "" && name != "" &&
		(strings.Contains(deviceName, name) || strings.Contains(name, deviceName))
}

func devices(ctx context.Context, c *app.Ctx, h client, _ core.ResolvedConnection, _ map[string]string) (any, error) {
	list, areas, err := both(
		func() ([]haDevice, error) { return h.deviceRegistry(ctx) },
		func() ([]haArea, error) { return h.areaRegistry(ctx) })
	if err != nil {
		return nil, err
	}
	areaName := map[string]string{}
	for _, a := range areas {
		areaName[a.AreaID] = a.Name
	}
	existing, err := db.Query[assetName](c.DB, "SELECT name, model, external_source, external_ref FROM assets WHERE archived_at IS NULL")
	if err != nil {
		return nil, err
	}
	items := []contract.ExternalDevice{}
	for _, d := range list {
		if d.Disabled {
			continue
		}
		item := contract.ExternalDevice{ID: d.ID, Name: d.ID, Manufacturer: d.Manufacturer, Model: d.Model}
		if name := cmp.Or(d.NameByUser, d.Name); name != nil {
			item.Name = *name
		}
		if d.AreaID != nil {
			if name, ok := areaName[*d.AreaID]; ok {
				item.Area, item.AreaID = &name, d.AreaID
			}
		}
		if !slices.ContainsFunc(existing, func(a assetName) bool { return deviceIsKnown(item, a) }) {
			items = append(items, item)
		}
	}
	slices.SortStableFunc(items, func(a, b contract.ExternalDevice) int { return collate.Compare(a.Name, b.Name) })
	return contract.ListDevicesResponse{Items: items}, nil
}

func integration() core.Integration {
	return core.Integration{
		Kind:         kind,
		Capabilities: []string{"entities", "notify-services", "calendars", "devices", "areas"},
		Validate:     validate,
		Test:         test,
		Operations: map[string]core.IntegrationOperation{
			"entities":        operation(entities),
			"notify-services": operation(notifyServices),
			"calendars":       operation(calendars),
			"devices":         operation(devices),
			"areas":           operation(areas),
		},
	}
}
