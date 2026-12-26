package api

import (
	"net/http"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

// visible takes off a task what its caller may not see.
func visible(c *app.Ctx, task contract.Task, err error) (contract.Task, error) {
	if err == nil {
		err = core.HideForeignBillURLs(c, &task)
	}
	return task, err
}

// completed answers a completion or skip; the replay of one that was already recorded is a 200.
func completed[P, B any](r *Req[P, none, B], out contract.CompleteTaskResponse, replayed bool, err error) (contract.CompleteTaskResponse, error) {
	if err == nil {
		err = core.HideForeignBillURLs(r.Ctx, &out.Task)
	}
	if replayed {
		r.Status(http.StatusOK)
	}
	return out, err
}

func init() {
	bind(contract.OpTasksList, func(r *Req[none, contract.ListTasksQuery, none]) (contract.Page[contract.Task], error) {
		page, err := core.ListTasks(r.Ctx, r.Query)
		if err != nil {
			return page, err
		}
		tasks := make([]*contract.Task, len(page.Items))
		for i := range page.Items {
			tasks[i] = &page.Items[i]
		}
		return page, core.HideForeignBillURLs(r.Ctx, tasks...)
	})
	create(contract.OpTasksCreate, func(c *app.Ctx, in contract.CreateTaskRequest) (contract.Task, error) {
		task, err := core.CreateTaskFor(c, in)
		return visible(c, task, err)
	})
	create(contract.OpTasksPreview, core.PreviewTask)
	bind(contract.OpTasksGet, func(r *Req[contract.IDParams, none, none]) (contract.TaskDetail, error) {
		detail, err := core.TaskDetail(r.Ctx, r.Params.ID)
		if err != nil {
			return detail, err
		}
		return detail, core.HideForeignBillURLs(r.Ctx, &detail.Task)
	})
	update(contract.OpTasksUpdate, func(c *app.Ctx, id string, patch contract.UpdateTaskRequest) (contract.Task, error) {
		task, err := core.ChangeTask(c, id, patch)
		return visible(c, task, err)
	})
	remove(contract.OpTasksDelete, core.DeleteTask)
	update(contract.OpTasksStepsPut, core.ReplaceTaskSteps)
	bind(contract.OpTasksComplete, func(r *Req[contract.IDParams, none, contract.CompleteTaskRequest]) (contract.CompleteTaskResponse, error) {
		out, replayed, err := core.CompleteTaskByCaller(r.Context(), r.Ctx, r.Params.ID, r.Body)
		return completed(r, out, replayed, err)
	})
	bind(contract.OpTasksSkip, func(r *Req[contract.IDParams, none, contract.SkipTaskRequest]) (contract.CompleteTaskResponse, error) {
		out, replayed, err := core.SkipTaskByCaller(r.Ctx, r.Params.ID, r.Body)
		return completed(r, out, replayed, err)
	})
	update(contract.OpTasksSnooze, func(c *app.Ctx, id string, in contract.SnoozeTaskRequest) (contract.Task, error) {
		task, err := core.SnoozeTask(c, id, in.Until)
		return visible(c, task, err)
	})

	bind(contract.OpPreparationsList, func(r *Req[contract.IDParams, none, none]) (contract.Page[contract.Preparation], error) {
		items, err := core.ListPreparations(r.Ctx, r.Params.ID)
		return contract.Page[contract.Preparation]{Items: items}, err
	})
	update(contract.OpPreparationsCreate, core.CreatePreparation)
	bind(contract.OpPreparationsUpdate, func(r *Req[contract.PreparationParams, none, contract.UpdatePreparationRequest]) (contract.Preparation, error) {
		return core.UpdatePreparation(r.Ctx, r.Params.ID, r.Params.PrepID, r.Body)
	})
	bind(contract.OpPreparationsDelete, func(r *Req[contract.PreparationParams, none, none]) (none, error) {
		return none{}, core.DeletePreparation(r.Ctx, r.Params.ID, r.Params.PrepID)
	})
	bind(contract.OpPreparationsComplete, func(r *Req[contract.PreparationParams, none, contract.CompletePreparationRequest]) (contract.Preparation, error) {
		return core.CompletePreparation(r.Ctx, r.Params.ID, r.Params.PrepID, r.Body)
	})

	list(contract.OpCompletionsList, core.ListCompletions)
	bind(contract.OpCompletionsUndo, func(r *Req[contract.IDParams, none, none]) (none, error) {
		return none{}, core.UndoCompletion(r.Context(), r.Ctx, r.Params.ID)
	})
}
