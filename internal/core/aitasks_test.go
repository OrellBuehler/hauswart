package core

import (
	"context"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type recordedAITask struct {
	Kind  string `json:"kind"`
	Bytes struct {
		Bytes []byte `json:"$bytes"`
	} `json:"bytes"`
	Filename       string             `json:"filename"`
	DeclaredMime   string             `json:"declaredMime"`
	Note           schema.Opt[string] `json:"note"`
	BookID         *string            `json:"bookId"`
	AssetID        *string            `json:"assetId"`
	Odometer       *float64           `json:"odometer"`
	FullTank       *bool              `json:"fullTank"`
	FuelDate       *string            `json:"fuelDate"`
	IdempotencyKey *string            `json:"idempotencyKey"`
}

func (in recordedAITask) request() contract.CreateAITaskRequest {
	return contract.CreateAITaskRequest{
		File: &schema.File{Name: in.Filename, Type: in.DeclaredMime, Bytes: in.Bytes.Bytes}, Kind: in.Kind, Note: in.Note,
		BookID: in.BookID, AssetID: in.AssetID, Odometer: in.Odometer, FullTank: in.FullTank, FuelDate: in.FuelDate,
		IdempotencyKey: in.IdempotencyKey,
	}
}

// silentChannel takes every notification and reports no target.
type silentChannel struct{}

func (silentChannel) Deliver(context.Context, *app.Ctx, DeliverableNotification, Recipient, []ChannelAction, []string) ([]DeliveryOutcome, error) {
	return nil, nil
}

// Queued pictures are left out of the recording (the encoders differ, so their bytes, hash and size do), as are refused
// files (TypeScript throws an error of its own there, which the API tests see as what Go answers) and the channel that
// fails, which the delivery tests cover.
func TestAITasksAgainstTypeScript(t *testing.T) {
	t.Setenv("HAUSWART_FILES_DIR", t.TempDir())
	t.Cleanup(NotificationChannels.Register("test", silentChannel{}))
	closeWith := func(c *app.Ctx, id string, end func(aiTask) error) (contract.AITask, error) {
		task, err := findAITask(c, id)
		if err == nil {
			err = end(task)
		}
		if err != nil {
			return contract.AITask{}, err
		}
		return GetAITask(c, id)
	}
	golden.ReplayDB(t, "testdata/aitasks.json.gz", map[string]any{
		"assertTaskOpenForBooking": assertTaskOpenForBooking,
		"takeLease":                takeLease,
		"claimAiTask":              ClaimAITask,
		"claimIsActive": func(_ *app.Ctx, at *struct {
			Ms int64 `json:"$date"`
		}, now int64) bool {
			if at == nil {
				return claimIsActive(nil, now)
			}
			return claimIsActive(new(dates.Instant(at.Ms)), now)
		},
		"createAiTask": func(c *app.Ctx, in recordedAITask, userID string) (contract.AITask, error) {
			return createAITask(c, in.request(), userID)
		},
		"recordAiTask": func(c *app.Ctx, in recordedAITask, userID string) (any, error) {
			task, replayed, err := RecordAITask(c, in.request(), userID)
			return map[string]any{"task": task, "replayed": replayed}, err
		},
		"completeAiTask": func(c *app.Ctx, id string, in contract.CompleteAITaskRequest, via string, userID *string) (contract.AITask, error) {
			return closeWith(c, id, func(t aiTask) error { return completeAITask(c, t, in, via, userID) })
		},
		"completeAiTaskAndNotify": func(c *app.Ctx, id string, in contract.CompleteAITaskRequest, via string, userID *string) (contract.AITask, error) {
			return CompleteAITask(context.Background(), c, id, in, via, userID)
		},
		"dismissAiTask": func(c *app.Ctx, id string, in contract.DismissAITaskRequest, via string, userID *string) (contract.AITask, error) {
			return closeWith(c, id, func(t aiTask) error { return dismissAITask(c, t, in.Reason.V, via, userID) })
		},
		"dismissAiTaskAndNotify": func(c *app.Ctx, id string, in contract.DismissAITaskRequest, via string, userID *string) (contract.AITask, error) {
			return DismissAITask(context.Background(), c, id, in, via, userID)
		},
		"deleteAiTask": func(c *app.Ctx, viewer struct {
			ID   string `json:"id"`
			Role string `json:"role"`
		}, id string) error {
			return DeleteAITask(c, viewer.ID, viewer.Role, id)
		},
		"getAiTask": GetAITask,
		"listAiTasks": func(c *app.Ctx, q contract.ListAITasksQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListAITasks(c, q)
		},
		"countAiTasks": func(c *app.Ctx, q contract.CountAITasksQuery) (int64, error) {
			return CountAITasks(c, q.Status, q.Kind)
		},
		// It reads the files of the test that recorded it.
	}, "taskPreview")
}
