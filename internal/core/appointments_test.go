package core

import (
	"errors"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// recordedAppointment is the input of the TypeScript services, which takes instants in milliseconds.
type recordedAppointment struct {
	Title         *string            `json:"title"`
	Notes         schema.Opt[string] `json:"notes"`
	Location      schema.Opt[string] `json:"location"`
	AllDay        *bool              `json:"allDay"`
	StartsAt      *int64             `json:"startsAt"`
	EndsAt        *int64             `json:"endsAt"`
	StartDate     *string            `json:"startDate"`
	EndDate       *string            `json:"endDate"`
	TaskID        schema.Opt[string] `json:"taskId"`
	AssetID       schema.Opt[string] `json:"assetId"`
	ContactID     schema.Opt[string] `json:"contactId"`
	OccurrenceKey schema.Opt[string] `json:"occurrenceKey"`
	Status        *string            `json:"status"`
}

func instantOf(ms *int64) *dates.Instant {
	if ms == nil {
		return nil
	}
	return ptr(dates.Instant(*ms))
}

type recordedSpan struct {
	AllDay    bool   `json:"allDay"`
	StartsAt  int64  `json:"startsAt"`
	EndsAt    int64  `json:"endsAt"`
	StartDate string `json:"startDate"`
	EndDate   string `json:"endDate"`
}

func (s recordedSpan) row() row.Appointment {
	a := row.Appointment{AllDay: s.AllDay, StartDate: &s.StartDate, EndDate: &s.EndDate}
	a.StartsAt, a.EndsAt = instantOf(&s.StartsAt), instantOf(&s.EndsAt)
	return a
}

var errNoInstant = errors.New("the stored date has no instant")

// Two recorded completions are left out: one ran beside another of the same appointment, one read the signals of a stand-in.
func TestAppointmentsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/appointments.json.gz", map[string]any{
		"pinnableOccurrenceKey": func(_ *app.Ctx, key *string) *string { return pinnableOccurrence(key) },
		"whenProblem": func(_ *app.Ctx, s recordedSpan) any {
			field, message := contract.AppointmentSpanProblem(s.AllDay, s.StartsAt, s.EndsAt, s.StartDate, s.EndDate)
			if message == "" {
				return nil
			}
			return map[string]any{"field": field, "message": message}
		},
		"startInstant": func(_ *app.Ctx, s recordedSpan, zone string) (int64, error) {
			start, _, ok := appointmentSpan(s.row(), zone)
			if !ok {
				return 0, errNoInstant
			}
			return start, nil
		},
		"endInstant": func(_ *app.Ctx, s recordedSpan, zone string) (int64, error) {
			_, end, ok := appointmentSpan(s.row(), zone)
			if !ok {
				return 0, errNoInstant
			}
			return end, nil
		},
		"listAppointments": func(c *app.Ctx, q contract.ListAppointmentsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListAppointments(c, q)
		},
		"getAppointment": func(c *app.Ctx, id string) (contract.Appointment, error) {
			r, err := findAppointment(c, id)
			return wireAppointment(r), err
		},
		"createAppointment": func(c *app.Ctx, in recordedAppointment, createdBy *string) (contract.Appointment, error) {
			r, err := createAppointment(c, contract.CreateAppointmentRequest{
				Title: or(in.Title, ""), Notes: in.Notes, Location: in.Location, AllDay: or(in.AllDay, false),
				StartsAt: instantOf(in.StartsAt), EndsAt: instantOf(in.EndsAt), StartDate: in.StartDate, EndDate: in.EndDate,
				TaskID: in.TaskID, AssetID: in.AssetID, ContactID: in.ContactID, OccurrenceKey: in.OccurrenceKey,
			}, createdBy)
			return wireAppointment(r), err
		},
		"updateAppointment": func(c *app.Ctx, id string, in recordedAppointment) (contract.Appointment, error) {
			r, err := updateAppointment(c, id, contract.UpdateAppointmentRequest{
				Title: in.Title, Notes: in.Notes, Location: in.Location, AllDay: in.AllDay, StartsAt: instantOf(in.StartsAt),
				EndsAt: instantOf(in.EndsAt), StartDate: in.StartDate, EndDate: in.EndDate, TaskID: in.TaskID,
				AssetID: in.AssetID, ContactID: in.ContactID, OccurrenceKey: in.OccurrenceKey, Status: in.Status,
			})
			return wireAppointment(r), err
		},
		"deleteAppointment": DeleteAppointment,
		"completeAppointment": func(c *app.Ctx, id string, in struct {
			UserID      *string            `json:"userId"`
			Source      string             `json:"source"`
			Note        schema.Opt[string] `json:"note"`
			CompletedAt *int64             `json:"completedAt"`
		}) (contract.CompleteAppointmentResponse, error) {
			if in.UserID != nil {
				c = withUser(c, *in.UserID)
			}
			return completeAppointment(c, id, contract.CompleteAppointmentRequest{Note: in.Note, CompletedAt: instantOf(in.CompletedAt)},
				func() string { return in.Source })
		},
		// These are a line inside the service that uses them.
	}, "appointmentKey", "defaultEnd", "lastDay", "whenOf")
}
