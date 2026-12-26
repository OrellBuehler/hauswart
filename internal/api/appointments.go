package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpAppointmentsList, core.ListAppointments)
	create(contract.OpAppointmentsCreate, core.CreateAppointment)
	get(contract.OpAppointmentsGet, core.GetAppointment)
	update(contract.OpAppointmentsUpdate, core.UpdateAppointment)
	remove(contract.OpAppointmentsDelete, core.DeleteAppointment)
	bind(contract.OpAppointmentsComplete, func(r *Req[contract.IDParams, none, contract.CompleteAppointmentRequest]) (contract.CompleteAppointmentResponse, error) {
		out, err := core.CompleteAppointment(r.Ctx, r.Params.ID, r.Body)
		if err == nil && out.Task != nil {
			err = core.HideForeignBillURLs(r.Ctx, out.Task)
		}
		return out, err
	})
}
