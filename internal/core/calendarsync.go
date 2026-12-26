package core

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
)

// maxSyncOperations is the most calendar calls one run makes; what is left is done by the next run, which follows at
// once.
var maxSyncOperations = 100

// maxSyncFailures: a run stops after this many failed calls.
const maxSyncFailures = 5

// systemFailures say that the calendar system itself is out of reach or refuses us, so the other calls of the run would
// fail alike. The rest are about one event and the run goes on with the others.
var systemFailures = []string{"unauthorized", "forbidden", "network", "timeout", "tls", "server", "redirect",
	"blocked_host", "invalid_url", "token_unreadable"}

var syncMessages = map[string]string{
	"busy":                 "This calendar is being synced right now.",
	"disabled":             "This calendar target is switched off.",
	"no_connection":        "The connection to the calendar system is missing or switched off.",
	"provider_unavailable": "No adapter for this calendar system is running.",
	"unsupported":          "The calendar does not allow adding events.",
	"calendar_missing":     "The calendar does not exist any more.",
	"unconfirmed":          "The calendar did not show events that were just written. It may not keep their description.",
	"config_invalid":       "The settings of this calendar target are not valid.",
	"internal":             "An unexpected error occurred.",
}

type calendarSyncResult struct {
	OK     bool
	Error  *contract.CalendarSyncError
	Counts contract.CalendarSyncCounts
}

func calendarSyncFailure(code string) *contract.CalendarSyncError {
	return &contract.CalendarSyncError{Code: code, Message: syncMessages[code]}
}

// calendarFailureOf is what an error means for a run: the adapter's code and message, or `internal`.
func calendarFailureOf(err error) *contract.CalendarSyncError {
	if failure, ok := errors.AsType[*IntegrationError](err); ok {
		return &contract.CalendarSyncError{Code: failure.Code, Message: failure.Message}
	}
	logs.Error("calendar_sync.unexpected", err)
	return calendarSyncFailure("internal")
}

func isIntegrationCode(err error, code string) bool {
	failure, ok := errors.AsType[*IntegrationError](err)
	return ok && failure.Code == code
}

var syncing = struct {
	sync.Mutex
	targets map[string]bool
}{targets: map[string]bool{}}

// LockCalendarTarget takes the target's run lock, which keeps every other run (the scheduler's, a manual one) away until
// release is called; ok is false while a run holds it. Whoever works on the calendar of a target outside a run takes it
// the same way.
func LockCalendarTarget(id string) (release func(), ok bool) {
	syncing.Lock()
	defer syncing.Unlock()
	if syncing.targets[id] {
		return nil, false
	}
	syncing.targets[id] = true
	return func() {
		syncing.Lock()
		defer syncing.Unlock()
		delete(syncing.targets, id)
	}, true
}

// syncCalendarTarget brings the calendar of a target in line: it reads what the target wants, what is remembered (the
// links) and what the calendar holds, lets reconcile decide and applies the steps through the provider. Links are saved
// after every step, so that a run that dies in the middle leaves a state the next one goes on from. A failed run is a
// result, recorded on the target as its health with the back-off; a target that is switched off, whose connection is
// missing or whose adapter does not run is reported without touching its health. A target deleted during its run stops
// it at the next step (a 404, as for any that does not exist).
func syncCalendarTarget(ctx context.Context, c *app.Ctx, id string) (calendarSyncResult, error) {
	t, err := db.Get[row.CalendarTarget](c.DB, id)
	if err != nil || t == nil {
		return calendarSyncResult{}, orNotFound(err, "Calendar target")
	}
	release, ok := LockCalendarTarget(t.ID)
	if !ok {
		return calendarSyncResult{Error: calendarSyncFailure("busy")}, nil
	}
	defer release()
	return runCalendarSync(ctx, c, *t)
}

func runCalendarSync(ctx context.Context, c *app.Ctx, t row.CalendarTarget) (calendarSyncResult, error) {
	var none calendarSyncResult
	if !t.Enabled {
		return calendarSyncResult{Error: calendarSyncFailure("disabled")}, nil
	}
	connection, err := db.Get[row.Connection](c.DB, t.ConnectionID)
	if err != nil {
		return none, err
	}
	if connection == nil || !connection.Enabled {
		return calendarSyncResult{Error: calendarSyncFailure("no_connection")}, nil
	}
	provider, ok := CalendarProviders.Get(t.Provider)
	if !ok {
		return calendarSyncResult{Error: calendarSyncFailure("provider_unavailable")}, nil
	}

	fail := func(failure *contract.CalendarSyncError, counts *contract.CalendarSyncCounts) (calendarSyncResult, error) {
		if err := recordTargetFailure(c, t, failure.Code, counts); err != nil {
			return none, err
		}
		logs.Failed("calendar_sync.failed", "code", failure.Code, "provider", t.Provider)
		return calendarSyncResult{Error: failure, Counts: or(counts, contract.CalendarSyncCounts{})}, nil
	}

	cfg, err := targetConfig(t)
	if err != nil {
		logs.Error("calendar_sync.config_invalid", err)
		return fail(calendarSyncFailure("config_invalid"), nil)
	}

	resolved, err := ResolveConnection(c, *connection)
	var session CalendarSession
	if err == nil {
		session, err = provider.Open(ctx, resolved, t.RemoteCalendarID)
	}
	if err != nil {
		if isIntegrationCode(err, "not_found") {
			return fail(calendarSyncFailure("calendar_missing"), nil)
		}
		return fail(calendarFailureOf(err), nil)
	}
	capabilities := session.Capabilities()
	if err := saveCapabilities(c, t, capabilities); err != nil {
		return none, err
	}
	if err := saveRemoteName(c, t, session.Name()); err != nil {
		return none, err
	}
	if !capabilities.Create {
		return fail(calendarSyncFailure("unsupported"), nil)
	}

	from, to := syncReadRange(c.Now, config.TimeZone())
	operations, unconfirmed, err := planCalendarSync(ctx, c, t, cfg, session, from, to,
		provider.Fingerprint(resolved.Config))
	if err != nil {
		return fail(calendarFailureOf(err), nil)
	}

	done, err := applyCalendarOps(ctx, c, t.ID, session, operations, calendarApplyOptions{
		limit: maxSyncOperations, from: from, to: to, onRemoteDelete: cfg.OnRemoteDelete})
	if err != nil {
		return none, err
	}
	if done.vanished {
		return none, app.NotFound("Calendar target")
	}
	counts, failure := done.counts, done.failure
	counts.Unconfirmed += int64(len(unconfirmed))

	if len(done.awaiting) > 0 && !done.aborted {
		unfound, err := confirmCalendarUIDs(ctx, c, t.ID, session, from, to, done.awaiting)
		if err != nil && failure == nil {
			failure = calendarFailureOf(err)
		}
		counts.Unconfirmed += unfound
	}
	if failure == nil && counts.Unconfirmed > 0 {
		failure = calendarSyncFailure("unconfirmed")
	}
	if failure != nil {
		return fail(failure, &counts)
	}
	if err := recordTargetOk(c, t.ID, counts); err != nil {
		return none, err
	}
	return calendarSyncResult{OK: true, Counts: counts}, nil
}

func planCalendarSync(ctx context.Context, c *app.Ctx, t row.CalendarTarget, cfg contract.CalendarTargetConfig,
	session CalendarSession, from, to int64, fingerprint string,
) ([]calendarOp, []string, error) {
	capabilities := session.Capabilities()
	desired, err := buildDesiredItems(c, itemSettings{Config: cfg, UserID: t.UserID, Alarms: capabilities.Alarms,
		Fingerprint: fingerprint})
	if err != nil {
		return nil, nil, err
	}
	remote, err := session.ListEvents(ctx, from, to)
	if err != nil {
		return nil, nil, err
	}
	links, err := calendarLinks(c, t.ID)
	if err != nil {
		return nil, nil, err
	}
	operations, unconfirmed := reconcile(reconcileInput{Desired: desired, Links: links, Remote: remote,
		Capabilities: capabilities, OnRemoteDelete: cfg.OnRemoteDelete, Kinds: cfg.Kinds, Now: c.Now})
	return operations, unconfirmed, nil
}

type calendarApplyOptions struct {
	limit          int
	from, to       int64
	onRemoteDelete string
}

type calendarApplied struct {
	counts  contract.CalendarSyncCounts
	failure *contract.CalendarSyncError
	// aborted: the run stopped calling the calendar because it is out of reach.
	aborted bool
	// vanished: the target was deleted meanwhile; nothing more is saved.
	vanished bool
	// awaiting are the refs of the events written without learning the calendar's id of them.
	awaiting []string
}

type calendarApplier struct {
	calendarApplied
	ctx        context.Context
	c          *app.Ctx
	targetID   string
	session    CalendarSession
	options    calendarApplyOptions
	markerSeen bool
}

// applyCalendarOps applies the steps of a plan. Steps that call the calendar are limited to options.limit calls (a
// replace makes two; counts.remaining says how many steps are left) and stop altogether once the calendar system is out
// of reach; the steps that only change what is remembered always run. A failed step is counted and the first failure
// kept; the others go on. The error is one of the database.
func applyCalendarOps(ctx context.Context, c *app.Ctx, targetID string, session CalendarSession, operations []calendarOp,
	options calendarApplyOptions,
) (calendarApplied, error) {
	a := calendarApplier{ctx: ctx, c: c, targetID: targetID, session: session, options: options}
	calls := 0
	for _, op := range operations {
		if !a.vanished {
			there, err := exists[row.CalendarTarget](c, targetID)
			if err != nil {
				return a.calendarApplied, err
			}
			a.vanished = !there
		}
		if a.vanished {
			break
		}
		if op.remote() {
			// The first call of a run is made whatever it costs.
			cost := 1
			if op.Type == opReplace {
				cost = 2
			}
			fits := calls+cost <= options.limit
			if calls == 0 {
				fits = options.limit > 0
			}
			if a.aborted || !fits {
				a.counts.Remaining++
				continue
			}
			calls += cost
		}
		if err := a.step(op); err != nil {
			problem := calendarFailureOf(err)
			a.counts.Failed++
			if a.failure == nil {
				a.failure = problem
			}
			logs.Failed("calendar_sync.operation_failed", "code", problem.Code, "operation", op.Type)
			if slices.Contains(systemFailures, problem.Code) || a.counts.Failed >= maxSyncFailures {
				a.aborted = true
			}
		}
	}
	return a.calendarApplied, nil
}

func (a *calendarApplier) step(op calendarOp) error {
	switch op.Type {
	case opCreate:
		uid, err := a.create(*op.Item)
		if err != nil {
			return err
		}
		a.counts.Created++
		return a.confirmFirst(*op.Item, uid)
	case opUpdate:
		// An event found gone when it was to be changed is a deleted event like any other.
		err := a.session.Update(a.ctx, *op.UID, op.Item.CalendarItem)
		if isIntegrationCode(err, "not_found") {
			return a.deletedMeanwhile(*op.Item, op.Link)
		}
		if err != nil {
			return err
		}
		if err := a.written(*op.Item, op.UID); err != nil {
			return err
		}
		a.counts.Updated++
	case opReplace:
		if err := a.remove(*op.UID, op.Link); err != nil {
			return err
		}
		uid, err := a.create(*op.Item)
		if err != nil {
			return err
		}
		a.counts.Replaced++
		return a.confirmFirst(*op.Item, uid)
	case opDelete:
		if err := a.remove(*op.UID, op.Link); err != nil {
			return err
		}
		a.counts.Deleted++
	case opAdopt:
		if err := setCalendarLinkUID(a.c, a.targetID, op.Item.Ref, *op.UID); err != nil {
			return err
		}
		a.counts.Adopted++
	case opAcknowledge:
		uid := op.UID
		if uid == nil && op.Link != nil {
			uid = op.Link.RemoteUid
		}
		if err := a.save(*op.Item, calendarLinkValues{RemoteUID: new(or(uid, NoUID)), Status: contract.CalendarLinkStatusSynced,
			Hash: op.Item.Hash, PushedAt: new(a.c.Instant())}); err != nil {
			return err
		}
		a.counts.Skipped++
	case opForget:
		if err := deleteCalendarLink(a.c, op.Link.ID); err != nil {
			return err
		}
		a.counts.Forgotten++
	case opTombstone:
		return a.tombstone(*op.Item)
	case opSkip:
		a.counts.Skipped++
	}
	return nil
}

func (a *calendarApplier) tombstone(item desiredItem) error {
	err := a.save(item, calendarLinkValues{Status: contract.CalendarLinkStatusForgotten, Hash: item.Hash})
	if err == nil {
		a.counts.Forgotten++
	}
	return err
}

// save writes the link of an item, only for a target that still exists.
func (a *calendarApplier) save(item desiredItem, values calendarLinkValues) error {
	return a.c.Tx(func() error {
		there, err := exists[row.CalendarTarget](a.c, a.targetID)
		if err != nil || !there {
			a.vanished = err == nil
			return err
		}
		return saveCalendarLink(a.c, a.targetID, item, values)
	})
}

func (a *calendarApplier) written(item desiredItem, uid *string) error {
	err := a.save(item, calendarLinkValues{RemoteUID: uid, Status: contract.CalendarLinkStatusSynced, Hash: item.Hash,
		PushedAt: new(a.c.Instant())})
	if err == nil && !a.vanished && uid == nil {
		a.awaiting = append(a.awaiting, item.Ref)
	}
	return err
}

func (a *calendarApplier) create(item desiredItem) (*string, error) {
	uid, err := a.session.Create(a.ctx, item.CalendarItem)
	if err != nil {
		return nil, err
	}
	return uid, a.written(item, uid)
}

// remove deletes an event and its link; an event that is gone already is what a delete wants.
func (a *calendarApplier) remove(uid string, link *row.CalendarLink) error {
	if err := a.session.Delete(a.ctx, uid); err != nil && !isIntegrationCode(err, "not_found") {
		return err
	}
	if link == nil {
		return nil
	}
	return deleteCalendarLink(a.c, link.ID)
}

func (a *calendarApplier) deletedMeanwhile(item desiredItem, link *row.CalendarLink) error {
	if link != nil && a.options.onRemoteDelete == contract.CalendarRemoteDeletePolicyForget {
		return a.tombstone(item)
	}
	uid, err := a.create(item)
	if err != nil {
		return err
	}
	a.counts.Created++
	return a.confirmFirst(item, uid)
}

// confirmFirst asks a calendar that does not say the id of a new event for it right away, for the first such event of a
// run. If the marker did not survive (some calendars drop the description) the run stops there, so such a calendar gets
// one stray event per run and not one per item; once the marker has been seen, the ids of the others are looked up
// together at the end.
func (a *calendarApplier) confirmFirst(item desiredItem, uid *string) error {
	if uid != nil || a.markerSeen || a.vanished {
		return nil
	}
	events, err := a.session.ListEvents(a.ctx, a.options.from, a.options.to)
	if err != nil {
		return err
	}
	found, ok := calendarUIDOf(events, item.Ref)
	if !ok {
		a.counts.Unconfirmed++
		if a.failure == nil {
			a.failure = calendarSyncFailure("unconfirmed")
		}
		a.aborted = true
		return nil
	}
	a.markerSeen = true
	if err := setCalendarLinkUID(a.c, a.targetID, item.Ref, found); err != nil {
		return err
	}
	a.awaiting = slices.DeleteFunc(a.awaiting, func(ref string) bool { return ref == item.Ref })
	return nil
}

// confirmCalendarUIDs looks up the events written without a known id by their ref and stores the ids. It answers how many were
// not found; those stay without an id and are looked for again by the next run.
func confirmCalendarUIDs(ctx context.Context, c *app.Ctx, targetID string, session CalendarSession, from, to int64,
	refs []string,
) (int64, error) {
	events, err := session.ListEvents(ctx, from, to)
	if err != nil {
		return 0, err
	}
	var missing int64
	for _, ref := range refs {
		uid, ok := calendarUIDOf(events, ref)
		if !ok {
			missing++
			continue
		}
		if err := setCalendarLinkUID(c, targetID, ref, uid); err != nil {
			return missing, err
		}
	}
	return missing, nil
}

// calendarUIDOf is the id of the first of the events found for a ref, NoUID when the calendar gives none; ok is false without
// any event.
func calendarUIDOf(events []RemoteEvent, ref string) (uid string, ok bool) {
	var ids []string
	for _, e := range events {
		if e.Ref == nil || *e.Ref != ref {
			continue
		}
		ok = true
		if e.UID != nil {
			ids = append(ids, *e.UID)
		}
	}
	if len(ids) == 0 {
		return NoUID, ok
	}
	return slices.MinFunc(ids, strings.Compare), ok
}
