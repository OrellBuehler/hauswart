package main

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

// remoteCalendars is the calendar provider of a kind in the test process.
type remoteCalendars string

func (k remoteCalendars) ask(method string, args map[string]any) map[string]any {
	args["kind"], args["method"] = string(k), method
	return args
}

func (k remoteCalendars) ListCalendars(ctx context.Context, connection core.ResolvedConnection) ([]contract.ExternalCalendar, error) {
	return outcome[[]contract.ExternalCalendar](ctx, "/calendar", k.ask("listCalendars", map[string]any{"connection": resolved(connection)}))
}

func (k remoteCalendars) Open(ctx context.Context, connection core.ResolvedConnection, calendarID string) (core.CalendarSession, error) {
	opened, err := outcome[struct {
		Session      int                           `json:"session"`
		Name         string                        `json:"name"`
		Capabilities contract.CalendarCapabilities `json:"capabilities"`
	}](ctx, "/calendar", k.ask("open", map[string]any{"connection": resolved(connection), "calendarId": calendarID}))
	if err != nil {
		return nil, err
	}
	return &remoteCalendar{provider: k, session: opened.Session, name: opened.Name, capabilities: opened.Capabilities}, nil
}

func (k remoteCalendars) Fingerprint(config map[string]any) string {
	out, err := outcome[string](context.Background(), "/calendar", k.ask("fingerprint", map[string]any{"config": config}))
	if err != nil {
		panic(err)
	}
	return out
}

type remoteCalendar struct {
	provider     remoteCalendars
	session      int
	name         string
	capabilities contract.CalendarCapabilities
}

func (s *remoteCalendar) Name() string                                { return s.name }
func (s *remoteCalendar) Capabilities() contract.CalendarCapabilities { return s.capabilities }

func (s *remoteCalendar) ask(method string, args map[string]any) map[string]any {
	args["session"] = s.session
	return s.provider.ask(method, args)
}

func (s *remoteCalendar) ListEvents(ctx context.Context, from, to int64) ([]core.RemoteEvent, error) {
	return outcome[[]core.RemoteEvent](ctx, "/calendar", s.ask("listEvents", map[string]any{"from": from, "to": to}))
}

func (s *remoteCalendar) Create(ctx context.Context, item core.CalendarItem) (*string, error) {
	out, err := outcome[struct {
		UID *string `json:"uid"`
	}](ctx, "/calendar", s.ask("create", map[string]any{"item": item}))
	return out.UID, err
}

func (s *remoteCalendar) Update(ctx context.Context, uid string, item core.CalendarItem) error {
	_, err := outcome[any](ctx, "/calendar", s.ask("update", map[string]any{"uid": uid, "item": item}))
	return err
}

func (s *remoteCalendar) Delete(ctx context.Context, uid string) error {
	_, err := outcome[any](ctx, "/calendar", s.ask("delete", map[string]any{"uid": uid}))
	return err
}
