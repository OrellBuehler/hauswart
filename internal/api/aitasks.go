package api

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/files"
)

// closedVia is `session` for a person in the browser, else the kind of the API token.
func closedVia(p *app.Principal) string {
	if p.Token != nil {
		return p.Token.Kind
	}
	return "session"
}

func init() {
	bind(contract.OpAITasksCreate, func(r *Req[none, none, contract.CreateAITaskRequest]) (contract.AITask, error) {
		task, replayed, err := core.RecordAITask(r.Ctx, r.Body, r.User.ID)
		if replayed {
			r.Status(200)
		}
		return task, err
	})
	list(contract.OpAITasksList, core.ListAITasks)
	list(contract.OpAITasksCount, func(c *app.Ctx, q contract.CountAITasksQuery) (contract.AITaskCount, error) {
		n, err := core.CountAITasks(c, q.Status, q.Kind)
		return contract.AITaskCount{Count: n}, err
	})
	get(contract.OpAITasksGet, core.GetAITask)

	bind(contract.OpAITasksPreview, func(r *Req[contract.IDParams, none, none]) (contract.Binary, error) {
		file, err := core.AITaskPreview(r.Ctx, r.Params.ID)
		if err != nil {
			return contract.Binary{}, err
		}
		return files.Answer(r.Call.R, files.Served{
			Mime: file.Mime, Filename: file.Filename, Disposition: "inline", ETag: file.ETag, Cache: "no-cache",
			Body: file.Bytes,
		})
	})
	bind(contract.OpAITasksComplete, func(r *Req[contract.IDParams, none, contract.CompleteAITaskRequest]) (contract.AITask, error) {
		return core.CompleteAITask(r.Call.R.Context(), r.Ctx, r.Params.ID, r.Body, closedVia(r.Principal), r.UserID())
	})
	bind(contract.OpAITasksDismiss, func(r *Req[contract.IDParams, none, contract.DismissAITaskRequest]) (contract.AITask, error) {
		return core.DismissAITask(r.Call.R.Context(), r.Ctx, r.Params.ID, r.Body, closedVia(r.Principal), r.UserID())
	})
	bind(contract.OpAITasksClaim, func(r *Req[contract.IDParams, none, none]) (contract.AITask, error) {
		return core.ClaimAITask(r.Ctx, r.Params.ID, r.User.ID)
	})
	remove(contract.OpAITasksDelete, func(c *app.Ctx, id string) error {
		return core.DeleteAITask(c, c.User.ID, c.User.Role, id)
	})
}
