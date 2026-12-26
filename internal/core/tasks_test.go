package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// recordedCompletion is the input of a completion as TypeScript spells it.
type recordedCompletion struct {
	Kind           string   `json:"kind"`
	Source         string   `json:"source"`
	UserID         *string  `json:"userId"`
	Note           *string  `json:"note"`
	OccurrenceKey  *string  `json:"occurrenceKey"`
	CompletedAt    *int64   `json:"completedAt"`
	IdempotencyKey *string  `json:"idempotencyKey"`
	CounterValue   *float64 `json:"counterValue"`
}

func TestTasksAgainstTypeScript(t *testing.T) {
	type summary struct{ Evaluated, Failed int64 }
	golden.ReplayDB(t, "testdata/tasks.json.gz", map[string]any{
		"listTasks": func(c *app.Ctx, q contract.ListTasksQuery, page contract.PaginationQuery, userID *string) (any, error) {
			asUser(c, userID)
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListTasks(c, q)
		},
		"getTask": GetTask,
		"createTask": func(c *app.Ctx, in contract.CreateTaskRequest, createdBy *string) (contract.Task, error) {
			return CreateTask(c, in, createdBy)
		},
		"updateTask": UpdateTask,
		"deleteTask": DeleteTask,
		"previewTrigger": func(c *app.Ctx, trigger contract.InputTrigger, options contract.PreviewTaskRequest) (contract.DueResult, error) {
			options.Trigger = trigger
			return PreviewTask(c, options)
		},

		"completeTask": func(c *app.Ctx, taskID string, in recordedCompletion) (any, error) {
			completion, task, replayed, err := CompleteTask(c, taskID, CompleteInput{Kind: in.Kind, Source: in.Source, UserID: in.UserID,
				Note: in.Note, OccurrenceKey: in.OccurrenceKey, CompletedAt: (*dates.Instant)(in.CompletedAt),
				IdempotencyKey: in.IdempotencyKey, CounterValue: in.CounterValue})
			return struct {
				Completion contract.Completion
				Task       contract.Task
				Replayed   bool
			}{completion, task, replayed}, err
		},
		"undoCompletion": undoCompletion,
		"snoozeTask":     SnoozeTask,
		"getCompletion":  GetCompletion,
		"recentCompletions": func(c *app.Ctx, limit int64) ([]contract.Completion, error) {
			return recentCompletions(c, nil, limit)
		},
		"recentCompletionsOf": func(c *app.Ctx, taskID string, limit int64) ([]contract.Completion, error) {
			return recentCompletions(c, &taskID, limit)
		},
		"listCompletions": func(c *app.Ctx, q contract.ListCompletionsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListCompletions(c, q)
		},

		"evaluateTaskById": evaluateTask,
		"evaluateAll": func(c *app.Ctx) (summary, error) {
			evaluated, failed, err := evaluateActive(c)
			return summary{evaluated, failed}, err
		},
		"runEvaluationCycle": func(c *app.Ctx) (any, error) {
			evaluated, failed, notifications, err := runEvaluationCycle(t.Context(), c)
			return struct{ Evaluated, Failed, Notifications int64 }{evaluated, failed, notifications}, err
		},

		"listPreparations":  ListPreparations,
		"createPreparation": createPreparation,
		"updatePreparation": UpdatePreparation,
		"deletePreparation": DeletePreparation,
		"completePreparation": func(c *app.Ctx, taskID, id string, by struct {
			UserID        *string `json:"userId"`
			OccurrenceKey *string `json:"occurrenceKey"`
		}) (contract.Preparation, error) {
			return completePreparation(c, taskID, id, by.UserID, by.OccurrenceKey)
		},

		"getTaskSteps":     TaskSteps,
		"replaceTaskSteps": ReplaceTaskSteps,

		"getUpcomingTasks": func(c *app.Ctx, filter struct {
			AssetID *string `json:"assetId"`
		}) (UpcomingTasks, error) {
			return upcomingTasks(c, filter.AssetID)
		},
		"getDashboard": func(c *app.Ctx) (contract.Dashboard, error) {
			c.User = &app.User{}
			return Dashboard(c)
		},
		"getStats": Stats,
	}, "clockAt", // the date of the context
		"preparationsForTasks") // takes the states of the engine; listPreparations and the dashboard go through it
}
