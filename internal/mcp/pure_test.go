package mcp

import (
	"encoding/json/jsontext"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// TestPure replays what the TypeScript server's helpers answered in its tests.
func TestPure(t *testing.T) {
	golden.Replay(t, "testdata/pure.json.gz", map[string]any{
		"appointmentRef": appointmentRef,
		"assetRow":       assetRow,
		"assigneeText":   assigneeText,
		"compact": func(v any) (jsontext.Value, error) {
			s, err := compact(v)
			return jsontext.Value(s), err
		},
		"completionRow":   completionRow,
		"describeTrigger": describeTrigger,
		"describeWhen": func(s struct {
			Status   string             `json:"status"`
			DueDate  *string            `json:"dueDate"`
			DueKind  string             `json:"dueKind"`
			Estimate *contract.Estimate `json:"estimate"`
		}) string {
			return describeWhen(s.Status, s.DueDate, s.DueKind, s.Estimate)
		},
		"loadConfig": func(env map[string]string) (map[string]string, error) {
			url, token, err := loadConfig(func(name string) (string, bool) {
				v, set := env[name]
				return v, set
			})
			return map[string]string{"url": url, "token": token}, err
		},
		"money":    money,
		"moreHint": moreHint,
		"nameKey":  nameKey,
		"plural": func(n int, one string, many *string) string {
			if many != nil {
				return plural(n, one, *many)
			}
			return plural(n, one)
		},
		"rate":               rate,
		"renderNotification": notificationText,
		"round": func(v float64, digits *int) float64 {
			if digits == nil {
				return round(v, 2)
			}
			return round(v, *digits)
		},
		"sameName": func(a *string, b string) bool { return a != nil && sameName(*a, b) },
		"taskRow": func(task contract.Task, users struct {
			Map [][2]string `json:"$map"`
		}) row {
			names := map[string]string{}
			for _, pair := range users.Map {
				names[pair[0]] = pair[1]
			}
			return taskRow(task, names)
		},
		"toMinor": toMinor,
	})
}
