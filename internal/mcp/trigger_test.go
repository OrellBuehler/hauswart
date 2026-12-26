package mcp

import (
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func parsed(t *testing.T, raw string) (string, error) {
	t.Helper()
	v, err := schema.ParseJSON([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	_, trigger, err := parseTrigger(v.(*schema.Obj))
	return trigger.Type, err
}

func TestTriggerDocsCoverTheSchema(t *testing.T) {
	var known, documented []string
	for _, option := range triggerSchema().Options {
		for _, f := range option.Fields {
			if f.Name == "type" {
				known = append(known, f.S.Values[0].(string))
			}
		}
	}
	help := triggerHelp()
	for _, d := range triggerDocs {
		documented = append(documented, d.kind)
		if got, err := parsed(t, d.example); err != nil || got != d.kind {
			t.Errorf("the example of %s is not one: %q %v", d.kind, got, err)
		}
		if !strings.Contains(help, "- "+d.kind+": ") || !strings.Contains(help, d.example) {
			t.Errorf("the help leaves out %s", d.kind)
		}
	}
	slices.Sort(known)
	slices.Sort(documented)
	if !slices.Equal(known, documented) {
		t.Errorf("documented %v, the schema knows %v", documented, known)
	}
}

func TestTriggerProblemsAreNamed(t *testing.T) {
	for raw, want := range map[string][]string{
		`{"v":2,"type":"one_off","date":"2026-12-24"}`: {"trigger.v"},
		`{"type":"daily"}`: {`"daily" is unknown`, "interval"},
		`{"type":"min_per_period","period":"decade","count":0}`: {"Invalid min_per_period trigger", "trigger.period", "trigger.count", `"count":2`},
		`{"type":"one_off","date":"2026-02-30"}`:                {"trigger.date: Expected a valid YYYY-MM-DD date"},
	} {
		_, err := parsed(t, raw)
		if code, _ := describe(err); code != contract.ErrorCodeInvalidRequest {
			t.Errorf("%s: refused as %q", raw, code)
		}
		for _, part := range want {
			if err == nil || !strings.Contains(err.Error(), part) {
				t.Errorf("%s: %v does not say %q", raw, err, part)
			}
		}
	}
}

func TestTriggerGetsItsVersion(t *testing.T) {
	v, err := schema.ParseJSON([]byte(`{"type":"one_off","date":"2026-12-24"}`))
	if err != nil {
		t.Fatal(err)
	}
	full, _, err := parseTrigger(v.(*schema.Obj))
	if err != nil || full.Get("v") != float64(1) {
		t.Errorf("v: %v %v", full.Get("v"), err)
	}
}
