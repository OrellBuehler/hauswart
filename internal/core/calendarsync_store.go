package core

import (
	"encoding/json/v2"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// maxRemoteName is the longest calendar name that is kept.
const maxRemoteName = 255

// targetConfig are the settings, checked again: a stored value that no longer fits is never silently repaired.
func targetConfig(t row.CalendarTarget) (contract.CalendarTargetConfig, error) {
	return schema.Stored[contract.CalendarTargetConfig](contract.CalendarTargetConfigSchema, t.Config, "calendar target settings")
}

// targetCapabilities is what the calendar allowed when it was last opened, nil before the first contact.
func targetCapabilities(t row.CalendarTarget) (*contract.CalendarCapabilities, error) {
	if t.Capabilities == nil {
		return nil, nil
	}
	out := &contract.CalendarCapabilities{}
	return out, json.Unmarshal(t.Capabilities, out)
}

func targetStats(t row.CalendarTarget) *contract.CalendarSyncCounts {
	if t.LastStats == nil {
		return nil
	}
	counts, err := schema.Stored[contract.CalendarSyncCounts](contract.CalendarSyncCountsSchema, t.LastStats, "sync counts")
	if err != nil {
		logs.Error("calendar_sync.stats_invalid", err)
		return nil
	}
	return &counts
}

// runnableCalendarTargets are those switched on whose connection is switched on, oldest first.
func runnableCalendarTargets(c *app.Ctx) ([]row.CalendarTarget, error) {
	return db.Query[row.CalendarTarget](c.DB, "SELECT "+row.CalendarTargetTable.Cols("t")+
		` FROM calendar_targets t JOIN connections c ON c.id = t.connection_id
		WHERE t.enabled = 1 AND c.enabled = 1 ORDER BY t.created_at, t.id`)
}

func setCalendarTarget(c *app.Ctx, id string, set db.Set) error {
	_, err := db.Update[row.CalendarTarget](c.DB, set, "WHERE id = ?", id)
	return err
}

func saveCapabilities(c *app.Ctx, t row.CalendarTarget, capabilities contract.CalendarCapabilities) error {
	known, err := targetCapabilities(t)
	if err != nil || known != nil && *known == capabilities {
		return err
	}
	return setCalendarTarget(c, t.ID, db.Set{"capabilities_json": capabilities})
}

// saveRemoteName keeps the calendar's name as its system reports it now, apart from the target's own name.
func saveRemoteName(c *app.Ctx, t row.CalendarTarget, name string) error {
	value := js.Cut(name, maxRemoteName)
	if t.RemoteName != nil && *t.RemoteName == value {
		return nil
	}
	return setCalendarTarget(c, t.ID, db.Set{"remote_name": value})
}

func recordTargetOk(c *app.Ctx, id string, counts contract.CalendarSyncCounts) error {
	return setCalendarTarget(c, id, db.Set{"status": contract.IntegrationStatusOk, "last_error": nil,
		"last_ok_at": c.Instant(), "last_checked_at": c.Instant(), "consecutive_failures": 0, "last_stats_json": counts})
}

// recordTargetFailure: a run that failed before it counted anything stores no counts, so that the target does not show
// those of the run before next to the error.
func recordTargetFailure(c *app.Ctx, t row.CalendarTarget, code string, counts *contract.CalendarSyncCounts) error {
	return setCalendarTarget(c, t.ID, db.Set{"status": contract.IntegrationStatusError, "last_error": code,
		"last_checked_at": c.Instant(), "consecutive_failures": t.ConsecutiveFailures + 1, "last_stats_json": counts})
}

func calendarLinks(c *app.Ctx, targetID string) ([]row.CalendarLink, error) {
	return db.List[row.CalendarLink](c.DB, "WHERE target_id = ?", targetID)
}

// countCalendarLinks is how many events are kept in the target's calendar: notes about deleted ones are not events.
func countCalendarLinks(c *app.Ctx, targetID string) (int64, error) {
	return db.Count[row.CalendarLink](c.DB, "WHERE target_id = ? AND status = 'synced'", targetID)
}

type calendarLinkValues struct {
	RemoteUID *string
	Status    string
	Hash      string
	// PushedAt is nil for a note that nothing was written for.
	PushedAt *dates.Instant
}

// saveCalendarLink creates the link of an item or replaces what it remembers: one row per target, kind, item and occurrence.
func saveCalendarLink(c *app.Ctx, targetID string, item desiredItem, v calendarLinkValues) error {
	_, err := db.InsertOr[row.CalendarLink](c.DB, db.Set{"target_id": targetID, "kind": item.Kind, "item_id": item.ItemID,
		"instance_key": item.InstanceKey, "ref": item.Ref, "remote_uid": v.RemoteUID, "status": v.Status,
		"content_hash": v.Hash, "last_pushed_at": v.PushedAt, "created_at": c.Instant(), "updated_at": c.Instant()},
		`ON CONFLICT(target_id, kind, item_id, instance_key) DO UPDATE SET ref = excluded.ref,
		remote_uid = excluded.remote_uid, status = excluded.status, content_hash = excluded.content_hash,
		last_pushed_at = excluded.last_pushed_at, updated_at = excluded.updated_at`)
	return err
}

// setCalendarLinkUID writes only the id the calendar gave the event.
func setCalendarLinkUID(c *app.Ctx, targetID, ref, uid string) error {
	_, err := db.Update[row.CalendarLink](c.DB, db.Set{"remote_uid": uid, "updated_at": c.Instant()},
		"WHERE target_id = ? AND ref = ?", targetID, ref)
	return err
}

func deleteCalendarLink(c *app.Ctx, id string) error {
	_, err := db.Delete[row.CalendarLink](c.DB, "WHERE id = ?", id)
	return err
}
