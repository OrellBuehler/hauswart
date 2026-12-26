package core

import (
	"context"
	"io"
	"slices"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Registry holds what adapters offer the core, by name, in the order it was added.
type Registry[T any] struct {
	mu    sync.RWMutex
	names []string
	items map[string]T
}

// Register adds or replaces an entry and returns the function that removes it.
func (r *Registry[T]) Register(name string, item T) (remove func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.items == nil {
		r.items = map[string]T{}
	}
	if _, there := r.items[name]; !there {
		r.names = append(r.names, name)
	}
	r.items[name] = item
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		delete(r.items, name)
		r.names = slices.DeleteFunc(r.names, func(n string) bool { return n == name })
	}
}

func (r *Registry[T]) Get(name string) (T, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	item, ok := r.items[name]
	return item, ok
}

// Names are those of the entries, in the order they were added.
func (r *Registry[T]) Names() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return slices.Clone(r.names)
}

func (r *Registry[T]) All() []T {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]T, len(r.names))
	for i, name := range r.names {
		out[i] = r.items[name]
	}
	return out
}

// IntegrationError is a failure of an outside system in a form the core can show: Code is short and machine-readable,
// Message is safe for the user (an adapter never puts tokens, bodies or entity states into it).
type IntegrationError struct {
	Code    string
	Message string
	// Field is the request field a check of the settings is about, "" when it is about none.
	Field string
	Cause error
}

func (e *IntegrationError) Error() string { return e.Code + ": " + e.Message }
func (e *IntegrationError) Unwrap() error { return e.Cause }

// Kind is what logs and delivery records call it.
func (e *IntegrationError) Kind() string { return "IntegrationError" }

// ResolvedConnection is a connection with its token decrypted; only adapters ever see this.
type ResolvedConnection struct {
	ID               string
	Kind             string
	UserID           *string
	BaseURL          string
	Token            string
	AllowInsecureTLS bool
	// AllowLoopback: household-wide connections and those of administrators may reach loopback addresses; members' may not.
	AllowLoopback bool
	Config        map[string]any
}

type ConnectionTestResult struct {
	OK bool
	// Error is set when OK is false.
	Error *IntegrationError
	// Info is harmless facts for the settings page: version, location name.
	Info map[string]any
}

// IntegrationOperation answers a read-only question of the UI (an entity picker, a device list) with what the contract
// of the endpoint says. Fails with an *IntegrationError.
type IntegrationOperation func(ctx context.Context, c *app.Ctx, connection ResolvedConnection, query map[string]string) (any, error)

// Integration is the adapter of a connected system.
type Integration struct {
	Kind         string
	Capabilities []string
	// Validate normalises what a person entered (the address, the kind-specific config) before it is saved. Optional.
	Validate func(baseURL string, config map[string]any) (string, map[string]any, error)
	// CheckReferences checks settings a person just submitted against what only the database knows. It gets what Validate
	// returned and is not run by a save that sends no settings, so a stale reference never blocks switching a connection
	// off. Fails with an *IntegrationError with Field "config". Optional.
	CheckReferences func(c *app.Ctx, config map[string]any) error
	// Test calls the system once and says whether it answers and accepts the token; an unreachable system is a result.
	Test       func(ctx context.Context, connection ResolvedConnection) ConnectionTestResult
	Operations map[string]IntegrationOperation
}

// Integrations by kind.
var Integrations Registry[Integration]

// ItemWhen is when something takes place, the same for every provider: a span of dates with an exclusive end (a single
// day ends the day after) or two instants.
type ItemWhen struct {
	AllDay    bool   `json:"allDay"`
	StartDate string `json:"startDate,omitzero"`
	EndDate   string `json:"endDate,omitzero"`
	StartsAt  int64  `json:"startsAt,omitzero"`
	EndsAt    int64  `json:"endsAt,omitzero"`
}

// CalendarItem is what the core wants to be in a calendar for one item. It never carries notes, comments or secrets.
type CalendarItem struct {
	// Ref is the item's stable name (`task-<id>-<occurrence>`): the event carries it so it can be found again.
	Ref     string `json:"ref"`
	Summary string `json:"summary"`
	// Description is plain text, without the marker the provider adds. May be empty.
	Description string   `json:"description"`
	Location    *string  `json:"location"`
	When        ItemWhen `json:"when"`
	// Path is where the item lives in the app (`/tasks/<id>`); the provider may add the app's address to make a link.
	Path string `json:"path"`
	// AlarmMinutes before the start a reminder rings, nil for none. Only calendars that keep reminders use it.
	AlarmMinutes *int64 `json:"alarmMinutes"`
}

// NoUID is what a link remembers as the id of an event that exists but has none to remember (a calendar that does not
// give ids): such an event cannot be changed or removed, only left as it is. NULL in a link means something else: the
// event was written and not found again yet.
const NoUID = ""

// RemoteEvent is an event the calendar holds, as far as the core needs to know.
type RemoteEvent struct {
	// UID is the calendar's own id of the event; nil when it does not say (it cannot then be changed or removed).
	UID *string `json:"uid"`
	// Ref is the name found on the event; nil for every event hauswart did not write.
	Ref *string `json:"ref"`
}

// CalendarSession is a calendar opened for one run. Its methods fail with an *IntegrationError.
type CalendarSession interface {
	// Name is the calendar's own name, for a target that was given none.
	Name() string
	Capabilities() contract.CalendarCapabilities
	// ListEvents is every event overlapping the span (instants in ms), ours and foreign ones alike.
	ListEvents(ctx context.Context, from, to int64) ([]RemoteEvent, error)
	// Create writes the event with the item's ref; the uid is nil when the calendar does not tell (it is found again by ref).
	Create(ctx context.Context, item CalendarItem) (uid *string, err error)
	Update(ctx context.Context, uid string, item CalendarItem) error
	Delete(ctx context.Context, uid string) error
}

// CalendarProvider is what a system with calendars offers the core.
type CalendarProvider interface {
	ListCalendars(ctx context.Context, connection ResolvedConnection) ([]contract.ExternalCalendar, error)
	// Open fails with the code `not_found` when the calendar no longer exists.
	Open(ctx context.Context, connection ResolvedConnection, calendarID string) (CalendarSession, error)
	// Fingerprint is what the provider adds to an item when it writes it, from the connection's settings and without
	// calling the calendar (the address the link in the description points to). It goes into the fingerprint of every
	// item, so a change of it writes the events again once. Empty when the provider adds nothing.
	Fingerprint(config map[string]any) string
}

// CalendarProviders by provider kind.
var CalendarProviders Registry[CalendarProvider]

type FinanceSyncResult struct {
	OK bool
	// Error is set when OK is false.
	Error *IntegrationError
	// Stats is what the run did, by name (`suggestions`, `autoAccepted`, `tasksCreated`, ...).
	Stats map[string]int64
}

// FinanceProvider is a finance system a person connects: it offers costs, assets and bill tasks as suggestions of its
// owner and keeps tasks of bills current.
type FinanceProvider struct {
	Kind string
	// Sync runs one sync of the person's own connection now. Failures of the provider are a result, not an error.
	Sync func(ctx context.Context, c *app.Ctx, connection row.Connection) (FinanceSyncResult, error)
}

// FinanceProviders by integration kind.
var FinanceProviders Registry[FinanceProvider]

// DocumentMeta is what the core keeps of a document: the same shape whatever the provider is.
type DocumentMeta struct {
	ExternalID int64
	Title      string
	// CreatedDate is the date on the document.
	CreatedDate *string
	// ModifiedAt is the provider's modification instant, ISO.
	ModifiedAt        *string
	CorrespondentID   *int64
	CorrespondentName *string
	TagIDs            []int64
	TagNames          []string
	MimeType          *string
	PageCount         *int64
	NoteCount         int64
	// The configured warranty fields as dates; nil when not configured or empty.
	WarrantyUntil         *string
	WarrantyExtendedUntil *string
}

type DocumentFile struct {
	// Body never yields more than the provider's size cap; it fails when the source exceeds it. The reader closes it.
	Body io.ReadCloser
	// ContentType is `application/octet-stream` unless the type is safe to show inline.
	ContentType string
	InlineSafe  bool
	Filename    string
	Size        *int64
}

type DocumentSearch struct {
	Q               string
	TagID           *int64
	CorrespondentID *int64
	Limit           int64
}

type UploadRequest struct {
	// Open reads the file from its start; it is called again when the file has to be sent once more.
	Open        func() (io.ReadCloser, error)
	Size        int64
	Filename    string
	ContentType string
	Title       string
}

// UploadOutcome is the new document, or the one that already existed (nil when the provider does not say which).
type UploadOutcome struct {
	Duplicate  bool
	ExternalID *int64
}

// DocumentProvider is what a system that holds the household's documents offers the core. Every method runs with the
// caller's own connection and fails with an *IntegrationError. Get answers nil when the connection's account cannot see
// the document (deleted or not shared), never an error.
type DocumentProvider interface {
	Search(ctx context.Context, connection ResolvedConnection, query DocumentSearch) ([]DocumentMeta, error)
	Get(ctx context.Context, connection ResolvedConnection, externalID int64) (*DocumentMeta, error)
	// OpenFile: kind is preview, thumb or download.
	OpenFile(ctx context.Context, connection ResolvedConnection, externalID int64, kind string, original bool) (*DocumentFile, error)
	// WebURL is the document in the provider's own web app.
	WebURL(connection ResolvedConnection, externalID int64) string
	// StartUpload hands a file over and returns the provider's task id.
	StartUpload(ctx context.Context, connection ResolvedConnection, request UploadRequest) (string, error)
	// AwaitUpload waits until the task is finished.
	AwaitUpload(ctx context.Context, connection ResolvedConnection, taskID string) (UploadOutcome, error)
	// ShareUploaded: the owner is the connection's account, the configured groups may view and change.
	ShareUploaded(ctx context.Context, connection ResolvedConnection, externalID int64) error
	// AddNote adds the note once: false when an identical one was already there.
	AddNote(ctx context.Context, connection ResolvedConnection, externalID int64, text string) (bool, error)
}

// DocumentProviders by document provider kind.
var DocumentProviders Registry[DocumentProvider]

type Recipient struct {
	ID     string
	Locale string
}

// DeliverableNotification is what a channel gets to see: the stored row with its parameters.
type DeliverableNotification struct {
	ID        string
	UserID    *string
	Kind      string
	TaskID    *string
	TitleKey  string
	Params    map[string]any
	URL       *string
	CreatedAt dates.Instant
	// OccurrenceKey is the task occurrence the notification is about; set for task stages.
	OccurrenceKey *string
}

// ChannelAction is a button the channel may offer. `complete` marks the task occurrence done; the id is a one-time token.
type ChannelAction struct{ ID, Kind string }

// DeliveryOutcome is what happened for one target of the recipient; `skipped` leaves no trace.
type DeliveryOutcome struct {
	// Status is sent, failed or skipped.
	Status string
	// Target is what was addressed, e.g. a notify service name; "" for none.
	Target string
	// Error is a short machine-readable code, never a message.
	Error string
}

// NotificationChannel is an outward delivery path (web push, a smart-home notify service, ...). The in-app list needs no
// channel: every notification is stored. A channel is called once per recipient and notification, after the core applied
// the person's push preferences and quiet hours; it finds the recipient's targets itself and reports one outcome per
// target. An error counts as one failed delivery, logged by channel name, and never blocks the others.
type NotificationChannel interface {
	// Deliver: with targets only to these (a retry of failed deliveries), nil means all of the recipient's.
	Deliver(ctx context.Context, c *app.Ctx, n DeliverableNotification, to Recipient, actions []ChannelAction, targets []string) ([]DeliveryOutcome, error)
}

// NotificationChannels by name.
var NotificationChannels Registry[NotificationChannel]
