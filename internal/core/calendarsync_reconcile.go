package core

import (
	"cmp"
	"maps"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/row"
)

// unconfirmedGraceMS is how long an event that was written without learning its id is waited for. A calendar that keeps
// the marker shows it within seconds; after this long the event is taken for deleted, so that a target that was stuck on
// it writes the item again.
const unconfirmedGraceMS = 30 * 60_000

// The steps towards a calendar that looks like the desired items. delete, update, replace and create call the calendar,
// skip does nothing, the others only change what is remembered.
const (
	opCreate  = "create"
	opUpdate  = "update"
	opReplace = "replace"
	opDelete  = "delete"
	// opAdopt: the event is there under an id the link did not have.
	opAdopt = "adopt"
	// opAcknowledge: the event is there and cannot be changed (a calendar that only creates, or gives no id).
	opAcknowledge = "acknowledge"
	// opForget drops the link and leaves the event where it is.
	opForget = "forget"
	// opTombstone: somebody deleted the event on purpose; a note keeps it from being written again.
	opTombstone = "tombstone"
	opSkip      = "skip"
)

var opOrder = map[string]int{opDelete: 0, opUpdate: 1, opReplace: 1, opCreate: 2,
	opAdopt: 3, opAcknowledge: 3, opForget: 3, opTombstone: 3, opSkip: 3}

type calendarOp struct {
	Type string
	Item *desiredItem
	Link *row.CalendarLink
	// UID of the event; nil where the calendar gave none.
	UID *string
	Ref string
	// Reason of a delete: obsolete (its item is gone), orphan (nothing remembers it) or duplicate.
	Reason string
}

func (op calendarOp) remote() bool {
	return op.Type == opDelete || op.Type == opUpdate || op.Type == opReplace || op.Type == opCreate
}

type reconcileInput struct {
	// Desired is what the target wants in the calendar now.
	Desired []desiredItem
	Links   []row.CalendarLink
	// Remote are the events found in the span that is written, ours (with a ref) and foreign ones.
	Remote         []RemoteEvent
	Capabilities   contract.CalendarCapabilities
	OnRemoteDelete string
	// Kinds the target carries: events of other kinds that nothing links are left alone.
	Kinds []string
	Now   int64
}

// reconcile compares what the target wants with what is remembered and with what the calendar holds, and answers the
// steps that make them agree, and the refs of events written a moment ago that the calendar does not show yet. It is
// pure, and a calendar in the planned state gives no steps.
//
// Per ref: only events with our ref are ever named. A wanted event that is there is left alone when the link's
// fingerprint is the item's, else changed in place (replaced by a calendar that cannot change events, kept as it is by
// one that can only create). A wanted, remembered one that is gone was deleted by somebody: it is written again, or
// noted and left out. What is not wanted any more is removed, as is what nothing remembers. Of two events with one ref
// the one the link names stays.
func reconcile(in reconcileInput) (operations []calendarOp, unconfirmed []string) {
	desired := byID(in.Desired, func(d desiredItem) string { return d.Ref })
	links := byID(in.Links, func(l row.CalendarLink) string { return l.Ref })
	events := map[string][]RemoteEvent{}
	for _, e := range in.Remote {
		if e.Ref != nil {
			events[*e.Ref] = append(events[*e.Ref], e)
		}
	}
	refs := slices.AppendSeq(slices.Collect(maps.Keys(desired)), maps.Keys(links))
	refs = slices.AppendSeq(refs, maps.Keys(events))
	slices.Sort(refs)

	type step struct {
		op    calendarOp
		start int64
	}
	var steps []step
	unconfirmed = []string{}
	push := func(op calendarOp) { steps = append(steps, step{op: op}) }
	// write is a step that puts an item into the calendar: those are done in the order of the items.
	write := func(op calendarOp) {
		steps = append(steps, step{op, itemStart(op.Item.When)})
	}

	for _, ref := range slices.Compact(refs) {
		var want *desiredItem
		if d, ok := desired[ref]; ok {
			want = &d
		}
		var link *row.CalendarLink
		if l, ok := links[ref]; ok {
			link = &l
		}
		if want == nil && link == nil && !slices.Contains(in.Kinds, kindOfRef(ref)) {
			continue
		}
		found := slices.Clone(events[ref])
		slices.SortStableFunc(found, compareEvents)
		// The event this item is: the one the link names, else the first.
		at := -1
		if link != nil && link.RemoteUid != nil && *link.RemoteUid != "" {
			at = slices.IndexFunc(found, func(e RemoteEvent) bool { return same(e.UID, link.RemoteUid) })
		}
		if at < 0 && len(found) > 0 {
			at = 0
		}
		var event *RemoteEvent
		extras := found
		if at >= 0 {
			event = new(found[at])
			extras = slices.Delete(found, at, at+1)
		}

		switch {
		case want != nil && event == nil:
			switch {
			case link != nil && link.Status == contract.CalendarLinkStatusForgotten:
				continue
			case link != nil && link.RemoteUid == nil && link.LastPushedAt != nil &&
				in.Now-int64(*link.LastPushedAt) < unconfirmedGraceMS:
				unconfirmed = append(unconfirmed, ref)
				continue
			case link != nil && in.OnRemoteDelete == contract.CalendarRemoteDeletePolicyForget:
				push(calendarOp{Type: opTombstone, Item: want, Link: link})
				continue
			case !in.Capabilities.Create:
				push(calendarOp{Type: opSkip, Ref: ref})
			default:
				write(calendarOp{Type: opCreate, Item: want, Link: link})
			}
		case want != nil:
			change := calendarOp{Item: want, Link: link, UID: event.UID}
			switch {
			case link != nil && link.Status == contract.CalendarLinkStatusSynced && link.ContentHash == want.Hash:
				if known := or(event.UID, NoUID); link.RemoteUid == nil || *link.RemoteUid != known {
					push(calendarOp{Type: opAdopt, Item: want, Link: link, UID: &known})
				}
			// Without an id the event cannot be changed or removed: remember it as it is.
			case event.UID == nil:
				change.Type = opAcknowledge
				push(change)
			case in.Capabilities.Update:
				change.Type = opUpdate
				write(change)
			case in.Capabilities.Create && in.Capabilities.Delete:
				change.Type = opReplace
				write(change)
			default:
				change.Type = opAcknowledge
				push(change)
			}
		case link != nil:
			if event != nil && event.UID != nil && in.Capabilities.Delete {
				push(calendarOp{Type: opDelete, Ref: ref, UID: event.UID, Link: link, Reason: "obsolete"})
			} else {
				push(calendarOp{Type: opForget, Link: link})
			}
		case event != nil:
			// Nothing remembers it and nothing wants it.
			extras = slices.Insert(extras, 0, *event)
		}

		reason := "orphan"
		if want != nil || link != nil {
			reason = "duplicate"
		}
		for _, extra := range extras {
			if extra.UID != nil && in.Capabilities.Delete {
				push(calendarOp{Type: opDelete, Ref: ref, UID: extra.UID, Reason: reason})
			}
		}
	}

	slices.SortStableFunc(steps, func(a, b step) int {
		return cmp.Or(cmp.Compare(opOrder[a.op.Type], opOrder[b.op.Type]), cmp.Compare(a.start, b.start))
	})
	return mapSlice(steps, func(s step) calendarOp { return s.op }), unconfirmed
}

func itemStart(when ItemWhen) int64 {
	if when.AllDay {
		return int64(dates.DayNumber(when.StartDate)) * dates.DayMS
	}
	return when.StartsAt
}

// compareEvents puts events that can be named first, then goes by id: the choice among duplicates does not depend on the
// order the calendar listed them in.
func compareEvents(a, b RemoteEvent) int {
	if (a.UID == nil) != (b.UID == nil) {
		if a.UID == nil {
			return 1
		}
		return -1
	}
	return strings.Compare(or(a.UID, ""), or(b.UID, ""))
}

// hasPendingChanges says, without asking the calendar, whether what is remembered differs from what is wanted: an item
// without a link, a link whose fingerprint is not the item's or whose event was never found again, a link without an
// item.
func hasPendingChanges(desired []desiredItem, links []row.CalendarLink) bool {
	byRef := byID(links, func(l row.CalendarLink) string { return l.Ref })
	wanted := map[string]bool{}
	for _, item := range desired {
		wanted[item.Ref] = true
		link, ok := byRef[item.Ref]
		if !ok || link.Status == contract.CalendarLinkStatusSynced && (link.ContentHash != item.Hash || link.RemoteUid == nil) {
			return true
		}
	}
	return slices.ContainsFunc(links, func(l row.CalendarLink) bool { return !wanted[l.Ref] })
}
