package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestDefectsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/defects.json.gz", map[string]any{
		"listDefects": func(c *app.Ctx, q contract.ListDefectsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListDefects(c, q)
		},
		"getDefect":        GetDefect,
		"eventsOf":         defectEventsOf,
		"getDefectDetail":  getDefectDetail,
		"handoverDeadline": handoverDeadline,
		"createDefect":     createDefect,
		"updateDefect":     updateDefect,
		"changeStatus":     changeDefectStatus,
		"addEvent":         addDefectEvent,
		"deleteDefect":     DeleteDefect,
		"getTimeline":      defectTimeline,
		"syncReminder": func(c *app.Ctx, d struct {
			ID           string  `json:"id"`
			Number       int64   `json:"number"`
			Title        string  `json:"title"`
			Status       string  `json:"status"`
			Severity     string  `json:"severity"`
			RoomID       *string `json:"roomId"`
			AssetID      *string `json:"assetId"`
			DeadlineDate *string `json:"deadlineDate"`
		}) error {
			return syncDefectReminder(c, contract.Defect{ID: d.ID, Number: d.Number, Title: d.Title, Status: d.Status,
				Severity: d.Severity, RoomID: d.RoomID, AssetID: d.AssetID, DeadlineDate: d.DeadlineDate})
		},
		// TypeScript answers how many defects it moved, which nothing reads.
		"recomputeHandoverDeadlines": func(c *app.Ctx) (int64, error) {
			date, err := handoverDeadline(c)
			if err != nil {
				return 0, err
			}
			moved, err := db.Value[int64](c.DB,
				"SELECT count(*) FROM defects WHERE deadline_source = 'handover' AND deadline_date IS NOT ?", date)
			if err != nil {
				return 0, err
			}
			return moved, recomputeHandoverDeadlines(c)
		},
	})
}
