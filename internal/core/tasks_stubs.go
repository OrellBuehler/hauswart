package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/row"
)

func GetTask(c *app.Ctx, id string) (contract.Task, error) { panic("not ported: tasks/tasks.ts") }
func CreateTask(c *app.Ctx, in contract.CreateTaskRequest, createdBy *string) (contract.Task, error) {
	panic("not ported: tasks/tasks.ts")
}
func UpdateTask(c *app.Ctx, id string, patch contract.UpdateTaskRequest) (contract.Task, error) {
	panic("not ported: tasks/tasks.ts")
}
func DeleteTask(c *app.Ctx, id string) error { panic("not ported: tasks/tasks.ts") }

// CompletionSourceFor is how a completion came in: what a session asked for, else the kind of the token.
func CompletionSourceFor(p *app.Principal, requested *string) string {
	panic("not ported: api/handlers/tasks.ts completionSourceFor")
}

type CompleteInput struct {
	Kind   string
	Source string
	UserID *string
	Note   *string
	// OccurrenceKey defaults to the occurrence the task shows now, CompletedAt to now.
	OccurrenceKey  *string
	CompletedAt    *dates.Instant
	IdempotencyKey *string
	CounterValue   *float64
}

// CompleteTask: replayed is true when the idempotency key matched an earlier request and nothing was written.
func CompleteTask(c *app.Ctx, taskID string, in CompleteInput) (completion contract.Completion, task contract.Task, replayed bool, err error) {
	panic("not ported: tasks/completions.ts")
}
func GetCompletion(c *app.Ctx, id string) (contract.Completion, error) {
	panic("not ported: tasks/completions.ts")
}

// EvaluateTasks works out the state of the tasks anew; one that fails is logged and counted.
func EvaluateTasks(c *app.Ctx, ids []string) (evaluated, failed int64, err error) {
	panic("not ported: tasks/evaluator.ts")
}

// evaluateTask is the new state, nil when there is no such task.
func evaluateTask(c *app.Ctx, id string) (*contract.TaskState, error) {
	panic("not ported: tasks/evaluator.ts evaluateTaskById")
}

// stateToDue is the stored state as the engine's result.
func stateToDue(s row.TaskState) (engine.Due, error) { panic("not ported: tasks/state.ts") }
func wireTaskState(s row.TaskState) (contract.TaskState, error) {
	panic("not ported: tasks/state.ts toStateRecord")
}

// preparationsForTasks: what to do before each task, by task id; the states are those of the tasks.
func preparationsForTasks(c *app.Ctx, states map[string]row.TaskState) (map[string][]contract.Preparation, error) {
	panic("not ported: tasks/preparations.ts")
}
func createPreparation(c *app.Ctx, taskID string, in contract.CreatePreparationRequest) (contract.Preparation, error) {
	panic("not ported: tasks/preparations.ts")
}

// triggerSignalNeeds is what the triggers look at in outside systems.
func triggerSignalNeeds(triggers []contract.Trigger) SignalNeeds {
	panic("not ported: tasks/signals.ts")
}

type UpcomingTasks struct {
	Counts       contract.DashboardCounts
	Upcoming     contract.DashboardUpcoming
	Preparations []contract.DashboardPreparation
}

// upcomingTasks is the task part of the dashboard, of one asset when it is given.
func upcomingTasks(c *app.Ctx, assetID *string) (UpcomingTasks, error) {
	panic("not ported: tasks/dashboard.ts")
}

// EvaluateAll evaluates every task that is not archived.
func EvaluateAll(c *app.Ctx) error { panic("not ported: tasks/evaluator.ts evaluateAll") }
