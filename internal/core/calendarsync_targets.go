package core

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

// removeLimit is the most calendar calls it takes to remove a target's events in one request.
const removeLimit = 1000

// Administrators (the admin scope) manage the household's targets, everybody their own.
func mayManageTarget(c *app.Ctx, t row.CalendarTarget) bool {
	if t.UserID == nil {
		return c.Principal.Has("admin")
	}
	return *t.UserID == c.User.ID
}

func wireTarget(c *app.Ctx, t row.CalendarTarget) (out contract.CalendarTarget, err error) {
	out = contract.CalendarTarget{ID: t.ID, Provider: t.Provider, Level: t.Level, OwnerID: t.UserID,
		RemoteCalendarID: t.RemoteCalendarID, RemoteName: t.RemoteName, Name: t.Name, Enabled: t.Enabled, Status: t.Status,
		LastError: t.LastError, LastOkAt: t.LastOkAt, LastCheckedAt: t.LastCheckedAt,
		NextAttemptAt: nextAttemptAt(t), ConsecutiveFailures: t.ConsecutiveFailures, LastStats: targetStats(t),
		CanManage: mayManageTarget(c, t), CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt}
	if out.Config, err = targetConfig(t); err != nil {
		return out, err
	}
	if out.Capabilities, err = targetCapabilities(t); err != nil {
		return out, err
	}
	out.EventCount, err = countLinks(c, t.ID)
	return out, err
}

// nextAttemptAt is not before when the scheduler looks at the target again: the last attempt plus the back-off after
// failures, else plus the regular interval. Nil for a target that is switched off or was never tried.
func nextAttemptAt(t row.CalendarTarget) *dates.Instant {
	if !t.Enabled || t.LastCheckedAt == nil {
		return nil
	}
	wait := int64(syncIntervalMS)
	if t.ConsecutiveFailures > 0 {
		wait = BackoffMS(t.ConsecutiveFailures, 0)
	}
	return dates.At(int64(*t.LastCheckedAt) + wait)
}

// ListCalendarTargets are the household's targets and the caller's own, household ones first.
func ListCalendarTargets(c *app.Ctx) (out contract.Page[contract.CalendarTarget], err error) {
	targets, err := db.List[row.CalendarTarget](c.DB, "WHERE user_id IS NULL OR user_id = ? ORDER BY level, created_at, id", c.User.ID)
	if err != nil {
		return out, err
	}
	for _, t := range targets {
		view, err := wireTarget(c, t)
		if err != nil {
			return out, err
		}
		out.Items = append(out.Items, view)
	}
	return out, nil
}

// manageableTarget is a target the caller may change: another person's is a 404 exactly like a missing one, the
// household's are administrators' business.
func manageableTarget(c *app.Ctx, id string) (row.CalendarTarget, error) {
	t, err := db.Get[row.CalendarTarget](c.DB, id)
	if err != nil || t == nil || t.UserID != nil && *t.UserID != c.User.ID {
		return row.CalendarTarget{}, orNotFound(err, "Calendar target")
	}
	if !mayManageTarget(c, *t) {
		return row.CalendarTarget{}, app.Forbidden("Only administrators change the household's calendars.")
	}
	return *t, nil
}

// calendarRefused is the 400 on remoteCalendarId for a calendar a target cannot use; details.code tells which, so that a
// client words them apart without the English.
func calendarRefused(code, message string) error {
	return app.InvalidFieldWith("remoteCalendarId", message, map[string]any{"code": code})
}

// calendarUpstream is an adapter failure as the API shows it; a calendar that is not there is the caller's mistake.
func calendarUpstream(err error) error {
	failure, ok := errors.AsType[*IntegrationError](err)
	switch {
	case !ok:
		return err
	case failure.Code == "not_found":
		return calendarRefused("calendar_not_found", "This calendar was not found.")
	}
	return app.NewError(contract.ErrorCodeUpstreamError, failure.Message).With(map[string]any{"code": failure.Code})
}

func calendarProvider(kind string) (CalendarProvider, error) {
	provider, ok := CalendarProviders.Get(kind)
	if !ok {
		return nil, app.NewError(contract.ErrorCodeNotFound, "This integration is not available")
	}
	return provider, nil
}

func openCalendar(ctx context.Context, c *app.Ctx, provider CalendarProvider, connection row.Connection, calendarID string) (CalendarSession, error) {
	resolved, err := ResolveConnection(c, connection)
	if err != nil {
		return nil, err
	}
	return provider.Open(ctx, resolved, calendarID)
}

// orderedKinds puts the kinds in their canonical order, as they are stored.
func orderedKinds(kinds []string) []string {
	return slices.DeleteFunc(slices.Clone(contract.CalendarItemKinds), func(k string) bool { return !slices.Contains(kinds, k) })
}

// `mine` means the person's own tasks; a household target has no person.
func assertScope(level string, cfg contract.CalendarTargetConfig) error {
	if level == "household" && cfg.Scope == contract.FeedScopeMine {
		return app.InvalidField("config", "A calendar of the household has no owner, so its scope can only be all.")
	}
	return nil
}

// CreateCalendarTarget adds a calendar to push into. The level follows the kind of connection (the household's, or the
// caller's own); the calendar is opened once to see that it exists and allows adding events, and the first sync follows
// at once.
func CreateCalendarTarget(ctx context.Context, c *app.Ctx, in contract.CreateCalendarTargetRequest) (contract.CalendarTarget, error) {
	var none contract.CalendarTarget
	level := contract.IntegrationLevels[in.Provider]
	if level == "household" && !c.Principal.Has("admin") {
		return none, app.Forbidden("Only administrators add calendars of the household.")
	}
	if err := assertScope(level, in.Config); err != nil {
		return none, err
	}
	owner := connectionOwner(in.Provider, c.User.ID)
	connection, err := ConnectionOf(c, in.Provider, owner)
	if err != nil {
		return none, err
	}
	if connection == nil || !connection.Enabled {
		return none, app.NotFound("Connection")
	}
	provider, err := calendarProvider(in.Provider)
	if err != nil {
		return none, err
	}
	session, err := openCalendar(ctx, c, provider, *connection, in.RemoteCalendarID)
	if err != nil {
		return none, calendarUpstream(err)
	}
	capabilities := session.Capabilities()
	if !capabilities.Create {
		return none, calendarRefused("calendar_unsupported", "This calendar does not allow adding events.")
	}
	cfg := in.Config
	cfg.Kinds = orderedKinds(cfg.Kinds)
	t, err := db.Insert[row.CalendarTarget](c.DB, db.Set{"connection_id": connection.ID, "provider": in.Provider,
		"remote_calendar_id": in.RemoteCalendarID, "remote_name": js.Cut(session.Name(), maxRemoteName),
		"name": js.Cut(or(in.Name, session.Name()), 100), "level": level, "user_id": owner, "enabled": in.Enabled,
		"config_json": cfg, "capabilities_json": capabilities})
	if db.IsUnique(err) {
		return none, app.Conflict("This calendar already has a target.")
	}
	if err != nil {
		return none, err
	}
	if err := OnCalendarTargetChanged.Emit(c, t.ID); err != nil {
		return none, err
	}
	return wireTarget(c, t)
}

// UpdateCalendarTarget changes the name, whether it is on, or settings (merged over the stored ones); the next sync
// applies them.
func UpdateCalendarTarget(c *app.Ctx, id string, in contract.UpdateCalendarTargetRequest) (contract.CalendarTarget, error) {
	var none contract.CalendarTarget
	var updated *row.CalendarTarget
	err := c.Tx(func() error {
		t, err := manageableTarget(c, id)
		if err != nil {
			return err
		}
		cfg, err := targetConfig(t)
		if err != nil {
			return err
		}
		if change := in.Config; change != nil {
			if change.Kinds != nil {
				cfg.Kinds = change.Kinds
			}
			cfg.Direction = or(change.Direction, cfg.Direction)
			cfg.Scope = or(change.Scope, cfg.Scope)
			cfg.TimedMode = or(change.TimedMode, cfg.TimedMode)
			cfg.DueTime = or(change.DueTime, cfg.DueTime)
			cfg.DueDurationMinutes = or(change.DueDurationMinutes, cfg.DueDurationMinutes)
			if change.AlarmMinutes.Set {
				cfg.AlarmMinutes = change.AlarmMinutes.V
			}
			cfg.TitlePrefix = or(change.TitlePrefix, cfg.TitlePrefix)
			cfg.OnRemoteDelete = or(change.OnRemoteDelete, cfg.OnRemoteDelete)
			cfg.ConflictPolicy = or(change.ConflictPolicy, cfg.ConflictPolicy)
			cfg.Locale = or(change.Locale, cfg.Locale)
		}
		cfg.Kinds = orderedKinds(cfg.Kinds)
		if err := assertScope(t.Level, cfg); err != nil {
			return err
		}
		set := db.Set{}.Patch("name", in.Name).Patch("enabled", in.Enabled)
		if in.Config != nil {
			set["config_json"] = cfg
		}
		updated, err = db.UpdateOne[row.CalendarTarget](c.DB, set, "WHERE id = ?", t.ID)
		return err
	})
	if err != nil {
		return none, err
	}
	if err := OnCalendarTargetChanged.Emit(c, id); err != nil {
		return none, err
	}
	return wireTarget(c, *updated)
}

// DeleteCalendarTarget removes a target and what is remembered about its events. With removeRemote the events that were
// written are deleted from the calendar first (it needs a calendar that allows deleting, and a connection that is on);
// without it they stay where they are.
//
// Removing the events holds the target's run lock, so that no sync writes them again meanwhile; a sync that is going on
// makes the request a conflict at once rather than wait for a run that may take minutes. If the removal stops half way,
// the target is left switched off (the answer says so), because the items still exist and the next sync would write the
// removed events again; deleting it once more goes on from there.
func DeleteCalendarTarget(ctx context.Context, c *app.Ctx, id string, removeRemote bool) error {
	t, err := manageableTarget(c, id)
	if err != nil {
		return err
	}
	if removeRemote {
		release, ok := LockCalendarTarget(t.ID)
		if !ok {
			return app.Conflict("A sync of this calendar is running right now. Try again in a moment.").
				With(map[string]any{"code": "busy"})
		}
		defer release()
		if err := removeRemoteEvents(ctx, c, t); err != nil {
			return err
		}
	}
	_, err = db.Delete[row.CalendarTarget](c.DB, "WHERE id = ?", t.ID)
	return err
}

func removeRemoteEvents(ctx context.Context, c *app.Ctx, t row.CalendarTarget) error {
	connection, err := db.Get[row.Connection](c.DB, t.ConnectionID)
	if err != nil || connection == nil {
		return orNotFound(err, "Connection")
	}
	if !connection.Enabled {
		return app.Conflict("The connection is switched off. Switch it on to remove the events, or delete the calendar without removing them.")
	}
	provider, err := calendarProvider(t.Provider)
	if err != nil {
		return err
	}
	session, err := openCalendar(ctx, c, provider, *connection, t.RemoteCalendarID)
	if err != nil {
		// A calendar that is gone has no events left to remove.
		if isCode(err, "not_found") {
			return nil
		}
		return calendarUpstream(err)
	}
	capabilities := session.Capabilities()
	if !capabilities.Delete {
		return app.InvalidIn("query", "removeRemote", "This calendar does not allow deleting events.")
	}
	// Wider than a sync reads: events written long ago are ours to remove as well.
	_, to := syncReadRange(c.Now, config.TimeZone())
	from, to := c.Now-5*365*dates.DayMS, to+365*dates.DayMS
	remote, err := session.ListEvents(ctx, from, to)
	if err != nil {
		return calendarUpstream(err)
	}
	links, err := listLinks(c, t.ID)
	if err != nil {
		return err
	}
	operations, _ := reconcile(reconcileInput{Links: links, Remote: remote, Capabilities: capabilities,
		OnRemoteDelete: contract.CalendarRemoteDeletePolicyRecreate, Kinds: contract.CalendarItemKinds, Now: c.Now})
	// From here events are removed: if that stops, the target stays off so that a sync does not write them again.
	if t.Enabled {
		if err := updateTarget(c, t.ID, db.Set{"enabled": false}); err != nil {
			return err
		}
	}
	done, err := applyOperations(ctx, c, t.ID, session, operations, applyOptions{
		limit: removeLimit, from: from, to: to, onRemoteDelete: contract.CalendarRemoteDeletePolicyRecreate})
	if err != nil {
		return err
	}
	if done.failure == nil && done.counts.Remaining == 0 {
		return nil
	}
	message, code := "There are too many events to remove at once.", "too_many"
	if done.failure != nil {
		message, code = done.failure.Message, done.failure.Code
	}
	return app.NewError(contract.ErrorCodeUpstreamError, fmt.Sprintf("%s The calendar was switched off so that the events are not written again; delete it once more to remove the rest.", message)).
		With(map[string]any{"code": code, "deleted": done.counts.Deleted,
			"remaining": done.counts.Remaining + done.counts.Failed, "disabled": true})
}

// SyncCalendarTargetNow runs a sync now, whatever the back-off says. A failed run is a result, not an error.
func SyncCalendarTargetNow(ctx context.Context, c *app.Ctx, id string) (out contract.CalendarSync, err error) {
	t, err := manageableTarget(c, id)
	if err != nil {
		return out, err
	}
	result, err := syncCalendarTarget(ctx, c, t.ID)
	if err != nil {
		return out, err
	}
	fresh, err := db.Get[row.CalendarTarget](c.DB, t.ID)
	if err != nil || fresh == nil {
		return out, orNotFound(err, "Calendar target")
	}
	out.Ok, out.Error, out.Counts = result.OK, result.Error, result.Counts
	out.Target, err = wireTarget(c, *fresh)
	return out, err
}
