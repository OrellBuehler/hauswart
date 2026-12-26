package ical

import (
	"bytes"
	"compress/gzip"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

// recorded is what the TypeScript builder takes; a value it refuses may be one the Go types cannot hold, which the
// adapter refuses in its place.
type recorded struct {
	CalendarName         string          `json:"calendarName"`
	ProdID               string          `json:"prodId"`
	RefreshIntervalHours *jsontext.Value `json:"refreshIntervalHours"`
	Now                  int64           `json:"now"`
	Events               []struct {
		UID          string          `json:"uid"`
		Date         jsontext.Value  `json:"date"`
		Summary      string          `json:"summary"`
		Description  string          `json:"description"`
		Location     string          `json:"location"`
		Busy         bool            `json:"busy"`
		URL          *string         `json:"url"`
		Status       string          `json:"status"`
		Sequence     *float64        `json:"sequence"`
		LastModified *jsontext.Value `json:"lastModified"`
		Categories   []string        `json:"categories"`
		Alarm        *struct {
			Time       *string         `json:"time"`
			Zone       string          `json:"tz"`
			DaysBefore *jsontext.Value `json:"daysBefore"`
		} `json:"alarm"`
	} `json:"events"`
}

var errRefused = errors.New("refused")

// number is an optional value of the recording: absent is 0 and false, null (NaN in TypeScript) an error.
func number(v *jsontext.Value) (float64, bool, error) {
	if v == nil {
		return 0, false, nil
	}
	var n *float64
	if err := json.Unmarshal(*v, &n); err != nil || n == nil {
		return 0, true, errRefused
	}
	return *n, true, nil
}

func buildRecorded(in recorded) (string, error) {
	cal := Calendar{Name: in.CalendarName, ProdID: in.ProdID, Now: in.Now}
	hours, given, err := number(in.RefreshIntervalHours)
	if err != nil || given && hours == 0 {
		return "", errRefused
	}
	cal.RefreshHours = hours
	for _, e := range in.Events {
		event := Event{
			UID: e.UID, Summary: e.Summary, Description: e.Description, Location: e.Location, Busy: e.Busy, Status: e.Status,
			Categories: e.Categories,
		}
		if e.Date.Kind() == '"' {
			if err := json.Unmarshal(e.Date, &event.Date); err != nil {
				return "", err
			}
		} else {
			var span struct {
				Start    *string `json:"start"`
				End      string  `json:"end"`
				StartsAt int64   `json:"startsAt"`
				EndsAt   int64   `json:"endsAt"`
			}
			if err := json.Unmarshal(e.Date, &span); err != nil {
				return "", err
			}
			if span.Start != nil {
				if *span.Start == "" || span.End == "" {
					return "", errRefused
				}
				event.Date, event.EndDate = *span.Start, span.End
			}
			event.StartsAt, event.EndsAt = span.StartsAt, span.EndsAt
		}
		if e.URL != nil {
			event.URL = *e.URL
		}
		if e.Sequence != nil {
			if *e.Sequence != math.Trunc(*e.Sequence) {
				return "", errRefused
			}
			n := int64(*e.Sequence)
			event.Sequence = &n
		}
		modified, given, err := number(e.LastModified)
		if err != nil {
			return "", err
		}
		if given {
			n := int64(modified)
			event.LastModified = &n
		}
		if a := e.Alarm; a != nil {
			before, _, err := number(a.DaysBefore)
			if err != nil || before != math.Trunc(before) || a.Time != nil && *a.Time == "" {
				return "", errRefused
			}
			event.Alarm = &Alarm{Zone: a.Zone, DaysBefore: int64(before)}
			if a.Time != nil {
				event.Alarm.Time = *a.Time
			}
		}
		cal.Events = append(cal.Events, event)
	}
	return Build(cal)
}

// timed writes the recording without the calls that take the time of day as DTSTAMP, which no replay can repeat.
func timed(t *testing.T, file string) string {
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	all, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	zw := gzip.NewWriter(&out)
	for line := range bytes.Lines(all) {
		var c struct {
			Fn   string     `json:"fn"`
			Args []recorded `json:"args"`
		}
		if bytes.Contains(line, []byte(`"fn":"buildIcs"`)) {
			if err := json.Unmarshal(line, &c); err != nil {
				t.Fatal(err)
			}
			if c.Args[0].Now == 0 {
				continue
			}
		}
		if _, err := zw.Write(line); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "calls.json.gz")
	if err := os.WriteFile(path, out.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestICalAgainstTypeScript(t *testing.T) {
	golden.Replay(t, timed(t, "testdata/ical.json.gz"), map[string]any{
		"buildIcs":   buildRecorded,
		"escapeText": EscapeText,
		"foldLine":   FoldLine,
		"etagFor":    ETag,
	})
}
