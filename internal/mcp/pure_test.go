package mcp

import (
	"encoding/json/jsontext"
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/js"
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
		"completionRow": completionRow,
		"searchText": func(give, ref string) (map[string]any, error) {
			s, err := searchText(give, ref)
			return map[string]any{"text": s.text, "q": s.q, "cut": s.cut}, err
		},
		"tireRow":         tireRow,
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
		"nameKey":  js.NameKey,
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
		// Its recorded sets have a date where the contract has an instant: TestFindTireSets has the cases.
	}, "findTireSets")
}

func TestFindTireSets(t *testing.T) {
	of := func(id, season string, brand, model, size, dot string) contract.TireSet {
		given := func(s string) *string {
			if s == "" {
				return nil
			}
			return &s
		}
		return contract.TireSet{ID: id, Season: season, Brand: given(brand), Model: given(model), Size: given(size), Dot: given(dot)}
	}
	sets := []contract.TireSet{
		of("a1", "winter", "Musterreifen", "Frost", "205/55 R16", "2423"),
		of("a2", "summer", "Musterreifen", "Sommer", "205/55 R16", ""),
		of("a3", "all_season", "Beispielgummi", "", "", ""),
		of("a4", "winter", "Alt", "", "", ""),
	}
	sets[3].RetiredAt = new(dates.Instant(0))
	for ref, want := range map[string]string{
		"a2": "a2", "a4": "a4", "winter": "a1", "SUMMER": "a2", "all-season": "a3", "all_season": "a3", "all season": "a3",
		"winter musterreifen": "a1", "205/55 r16": "a1 a2", "2423": "a1", "winter tires": "a1", "tires": "", "   ": "",
		"winter pirelli": "", "alt": "",
	} {
		var got []string
		for _, s := range findTireSets(sets, ref) {
			got = append(got, s.ID)
		}
		if strings.Join(got, " ") != want {
			t.Errorf("%q finds %v, not %q", ref, got, want)
		}
	}
}

// What the recorded calls do not hold: the words and codes of a refusal.
func TestRefusalsAreNamed(t *testing.T) {
	refused := func(err error, message string) {
		t.Helper()
		code, got := "", ""
		if err != nil {
			code, got = describe(err)
		}
		if code != contract.ErrorCodeInvalidRequest || !strings.Contains(got, message) {
			t.Errorf("got %q %q, want invalid_request %q", code, got, message)
		}
	}
	for _, blank := range []string{"", " ", "\t", " \n "} {
		_, err := searchText("give the vehicle's id", blank)
		refused(err, "Nothing to look for: give the vehicle's id.")
	}
	for _, amount := range []string{"cheap", "1.234", ""} {
		_, err := toMinor(amount, "CHF")
		refused(err, "")
	}
}

func TestEveryNotificationKeyIsWritten(t *testing.T) {
	params := map[string]any{"title": "T", "date": "2026-01-01", "days": 3.0, "prep": "P", "overdue": 1.0, "due": 2.0,
		"soon": 3.0, "message": "M", "author": "A", "asset": "S", "more": 1.0, "reason": "R", "name": "N", "percent": 80.0}
	for _, key := range contract.NotificationTitleKeys {
		text := notificationText(contract.Notification{TitleKey: key, Params: params})
		if text == "" || strings.Contains(text, "undefined") {
			t.Errorf("%s is written as %q", key, text)
		}
	}
}

func TestSyncChangesKeepOneOrder(t *testing.T) {
	want := []string{"2 new suggestions", "1 transaction matching an entry made by hand", "1 booked automatically", "1 link written back"}
	for _, stats := range []string{
		`{"suggestions":2,"linkSuggestions":1,"autoAccepted":1,"skipped":3,"tasksCreated":0,"linksWritten":1}`,
		`{"linksWritten":1,"tasksCreated":0,"skipped":3,"autoAccepted":1,"linkSuggestions":1,"suggestions":2}`,
	} {
		if got := syncChanges(objectOf(jsontext.Value(stats))); !slices.Equal(got, want) {
			t.Errorf("%s: %q", stats, got)
		}
	}
}
