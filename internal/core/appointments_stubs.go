package core

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/row"
)

// appointmentWhen is the span of an appointment (whenOf); an all-day one ends the day after its last day.
func appointmentWhen(a row.Appointment) ItemWhen { panic("not ported: appointments/appointments.ts") }

// nextAppointmentSQL is a subquery for a select list: the next open appointment of the task whose id column is given, as JSON.
func nextAppointmentSQL(taskIDColumn string) string { panic("not ported: appointments/next.ts") }

func parseNextAppointment(raw *string) (*contract.NextAppointment, error) {
	panic("not ported: appointments/next.ts")
}
