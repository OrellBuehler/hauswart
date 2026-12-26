package core

import (
	"slices"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// Event is something that happened in one domain and that others react to. The listeners run one after the other before
// Emit returns, with the context of whoever emits: emitted inside the transaction of the change, the change and its
// reactions succeed or fail together.
type Event[T any] struct {
	mu        sync.Mutex
	listeners []*func(*app.Ctx, T) error
}

// On adds a listener and returns the function that removes it.
func (e *Event[T]) On(f func(*app.Ctx, T) error) (remove func()) {
	e.mu.Lock()
	defer e.mu.Unlock()
	entry := &f
	e.listeners = append(slices.Clone(e.listeners), entry)
	return func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		e.listeners = slices.DeleteFunc(slices.Clone(e.listeners), func(l *func(*app.Ctx, T) error) bool { return l == entry })
	}
}

// Emit runs the listeners in the order they were added; the first error ends it and goes to the emitter.
func (e *Event[T]) Emit(c *app.Ctx, payload T) error {
	e.mu.Lock()
	listeners := e.listeners
	e.mu.Unlock()
	for _, l := range listeners {
		if err := (*l)(c, payload); err != nil {
			return err
		}
	}
	return nil
}

// CompletionFacts is what other domains may know of a task completion.
type CompletionFacts struct {
	ID          string
	TaskID      string
	Kind        string
	UserID      *string
	CompletedAt dates.Instant
	// CompletedDate is CompletedAt as a date in the household time zone.
	CompletedDate string
	// CounterValue is the counter reading taken with the completion (given, or read from the counter).
	CounterValue *float64
}

// CompletionRevoked is an undone completion.
type CompletionRevoked struct {
	Completion CompletionFacts
	RevokedBy  string
}

var (
	// OnAttachmentsChanged: these attachments were deleted or their guest visibility changed (renderings that embed them are stale).
	OnAttachmentsChanged Event[[]string]
	// OnSignalNeedsChanged: what the household watches in outside systems changed (a task, preparation or hint reaction was saved).
	OnSignalNeedsChanged Event[struct{}]
	// OnConnectionChanged: a connection of this kind was saved, enabled or removed.
	OnConnectionChanged Event[string]
	// OnDocumentLinksChanged: a document was linked to something (other people's document caches should catch up).
	OnDocumentLinksChanged Event[struct{}]
	// OnCompletionRecorded: a completion was written (not for replays of an idempotent request).
	OnCompletionRecorded Event[CompletionFacts]
	// OnCompletionRevoked: a completion was undone.
	OnCompletionRevoked Event[CompletionRevoked]
	// OnFinanceLinksPending: a cost entry booked from this connection was created, changed or deleted: its back-link there
	// is to be written or removed.
	OnFinanceLinksPending Event[string]
	// OnCostEntryDeleted: the cost entry with this id was deleted (inside the deleting transaction): what pointed at it can let go.
	OnCostEntryDeleted Event[string]
	// OnCalendarTargetChanged: the calendar target with this id was created, changed or switched on: it is synced soon.
	OnCalendarTargetChanged Event[string]
)
