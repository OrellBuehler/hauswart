package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
)

// CalendarEntry is one thing that belongs in a calendar: what the iCal feed turns into an event and what calendar sync
// pushes into a connected calendar.
type CalendarEntry struct {
	Kind   string
	ItemID string
	// Instance is the occurrence of something that comes round (a task), "" for everything else.
	Instance string
	// UID is stable and has safe characters only: `task-<id>-<occurrence>`, `appointment-<id>`, ...
	UID         string
	When        ItemWhen
	Summary     string
	Description string
	Location    *string
	// Path is where the item lives in the app; the consumer adds the origin.
	Path string
	// Status is CONFIRMED or TENTATIVE, "" for none.
	Status string
	// Busy: shows as busy (appointments with a time).
	Busy bool
	// Alarmable: whether a reminder belongs to it (not for estimates, nor for appointments that are over).
	Alarmable bool
	// LastModified is the last change of the item itself, in ms.
	LastModified int64
	Categories   []string
}

type EntryOptions struct {
	Locale string
	// Scope is mine (tasks and appointments UserID is one of the assignees of, or that have none) or all.
	Scope  string
	UserID *string
	// IncludeEstimated adds estimated dates (medium confidence, within 45 days) for tasks without a due date.
	IncludeEstimated                                                  bool
	Tasks, Preparations, Defects, Warranties, Appointments, Insurance bool
	// SkipTaskSources leaves out tasks from these external sources: another entry stands for them.
	SkipTaskSources []string
}

func readCalendarEntries(c *app.Ctx, o EntryOptions) ([]CalendarEntry, error) {
	panic("not ported: calendar/entries.ts")
}
