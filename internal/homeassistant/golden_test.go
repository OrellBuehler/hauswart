package homeassistant

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/homeassistant.json.gz", map[string]any{
		"isUnavailableState": func(state *string) bool { return state == nil || unavailable(*state) },
		"parseNumericState": func(state any) *float64 {
			switch v := state.(type) {
			case string:
				return numericState(v)
			case float64:
				return &v
			}
			return nil
		},
		"toSignal": func(s struct {
			State       string `json:"state"`
			LastChanged string `json:"lastChanged"`
		}, seenAt int64) map[string]any {
			out := map[string]any{"numeric": numericState(s.State), "text": nil, "changedAt": nil, "seenAt": seenAt}
			if !unavailable(s.State) {
				out["text"] = s.State
			}
			if at, ok := parseDateTime(s.LastChanged); ok {
				out["changedAt"] = at
			}
			return out
		},
		"compileSummaryMatcher": func(match string) error {
			_, err := summaryMatcher(match)
			return err
		},
		"calendarEventsToDates":       eventDates,
		"buildActionableNotification": actionableNotification,
		"localDateTime":               localDateTime,
		"eventDescription":            eventDescription,
		"toHaEvent":                   toEvent,
		"toRemoteEvent":               toRemoteEvent,
		"featuresOf":                  features,
		"capabilitiesOf":              capabilitiesOf,
		"normalizeAppUrl":             normalizeAppURL,
		"validateInput": func(in struct {
			BaseURL string         `json:"baseUrl"`
			Config  map[string]any `json:"config"`
		}) (map[string]any, error) {
			baseURL, config, err := validate(in.BaseURL, in.Config)
			return map[string]any{"baseUrl": baseURL, "config": config}, err
		},
		"deviceIsKnown": func(device contract.ExternalDevice, asset struct {
			Name           string  `json:"name"`
			Model          *string `json:"model"`
			ExternalSource *string `json:"externalSource"`
			ExternalRef    *string `json:"externalRef"`
		}) bool {
			return deviceIsKnown(device, assetName(asset))
		},
		"renderPush": func(in struct {
			Notification struct {
				ID            string         `json:"id"`
				UserID        *string        `json:"userId"`
				Kind          string         `json:"kind"`
				TaskID        *string        `json:"taskId"`
				TitleKey      string         `json:"titleKey"`
				Params        map[string]any `json:"params"`
				URL           *string        `json:"url"`
				OccurrenceKey *string        `json:"occurrenceKey"`
			} `json:"notification"`
			Locale  string  `json:"locale"`
			AppURL  *string `json:"appUrl"`
			Actions []struct {
				ID   string `json:"id"`
				Kind string `json:"kind"`
			} `json:"actions"`
		}) (pushPayload, error) {
			n := in.Notification
			actions := []core.ChannelAction{}
			for _, a := range in.Actions {
				actions = append(actions, core.ChannelAction(a))
			}
			appURL := ""
			if in.AppURL != nil {
				appURL = *in.AppURL
			}
			return renderPush(core.DeliverableNotification{ID: n.ID, UserID: n.UserID, Kind: n.Kind, TaskID: n.TaskID,
				TitleKey: n.TitleKey, Params: n.Params, URL: n.URL, OccurrenceKey: n.OccurrenceKey}, in.Locale, appURL, actions)
		},
	},
		// Depends on ORIGIN, which a recording does not carry: TestAppAddress.
		"appUrlOf",
		// The cache of the entity picker, and the action id that the core writes and reads itself.
		"clearEntityCache", "notificationActionToken", "parseNotificationActionToken")
}

func TestAppAddress(t *testing.T) {
	for _, tc := range []struct {
		setting any
		origin  string
		want    string
	}{
		{"https://app.example.org/x/", "https://origin.example.org", "https://app.example.org/x"},
		{nil, "https://origin.example.org", "https://origin.example.org"},
		{"ftp://app.example.org", "https://origin.example.org", ""},
		{nil, "not a url", ""},
		{nil, "", ""},
	} {
		t.Setenv("ORIGIN", tc.origin)
		config := map[string]any{}
		if tc.setting != nil {
			config["appUrl"] = tc.setting
		}
		if got := appURLOf(config); got != tc.want {
			t.Errorf("appURLOf(%v) with ORIGIN %q is %q, wanted %q", tc.setting, tc.origin, got, tc.want)
		}
	}
}
