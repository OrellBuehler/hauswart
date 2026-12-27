package mcp

import (
	"encoding/json/v2"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"
)

// A client puts every description and input schema into the model's context in every conversation, so the tool list
// has a budget. Raise it on purpose only.
const contextBudget = 102_000

var toolName = regexp.MustCompile(`^[a-z]+(_[a-z]+)*$`)

// taggedFields are the names a handler reads its arguments by.
func taggedFields(t reflect.Type) []string {
	var out []string
	for f := range t.Fields() {
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		switch {
		case f.Anonymous && name == "":
			out = append(out, taggedFields(f.Type)...)
		case f.IsExported():
			out = append(out, name)
		}
	}
	return out
}

func TestCatalogue(t *testing.T) {
	seen := map[string]bool{}
	for _, tool := range catalogue {
		if !toolName.MatchString(tool.name) || seen[tool.name] || tool.title == "" || len(tool.description) <= 40 {
			t.Errorf("%s: bad or repeated name, no title or no description", tool.name)
		}
		seen[tool.name] = true
		declared := map[string]bool{}
		for _, f := range tool.input {
			declared[f.name] = true
		}
		if len(declared) != len(tool.input) {
			t.Errorf("%s declares an argument twice", tool.name)
		}
		// A struct two tools share may read more than one of them declares.
		read := taggedFields(tool.run.in)
		for name := range declared {
			if !slices.Contains(read, name) {
				t.Errorf("%s declares %s, which its handler does not read", tool.name, name)
			}
		}
	}
}

func TestContextBudget(t *testing.T) {
	srv := server(t, allScopes)
	if len(srv.tools) != len(catalogue) {
		t.Fatalf("a token with every scope gets %d of %d tools", len(srv.tools), len(catalogue))
	}
	length := func(s string) int { return len(utf16.Encode([]rune(s))) }
	size := 0
	for _, tool := range srv.tools {
		schema, err := json.Marshal(tool.listed()["inputSchema"])
		if err != nil {
			t.Fatal(err)
		}
		// A date is a string with a format, never the long pattern of one.
		if strings.Contains(string(schema), "[2468][048]") {
			t.Errorf("%s spells out the pattern of a date", tool.name)
		}
		size += length(tool.description) + length(string(schema))
	}
	if size > contextBudget {
		t.Errorf("the tool list takes %d characters, more than %d", size, contextBudget)
	}
}

// No tool needs two scopes yet; one that does is offered to a token that has both, and to no other.
func TestAToolNeedsEveryScopeItNames(t *testing.T) {
	both := &tool{name: "add_cost", mode: creating, scopes: []string{"write", "costs:write"}}
	all := catalogue
	catalogue = append(slices.Clip(all), both)
	defer func() { catalogue = all }()
	for _, c := range []struct {
		scopes  []string
		offered bool
	}{
		{[]string{"read", "write"}, false},
		{[]string{"read", "costs:write"}, false},
		{[]string{"read", "write", "costs:write"}, true},
	} {
		if slices.Contains(server(t, c.scopes).tools, both) != c.offered {
			t.Errorf("%v: offered should be %v", c.scopes, c.offered)
		}
	}
}

func theTool(t *testing.T, name string) *tool {
	t.Helper()
	i := slices.IndexFunc(catalogue, func(tool *tool) bool { return tool.name == name })
	if i < 0 {
		t.Fatalf("no tool %s", name)
	}
	return catalogue[i]
}

func TestTriggerTypesAreStatedOnce(t *testing.T) {
	preview := theTool(t, "preview_trigger").description
	for _, kind := range []string{"interval", "calendar", "min_per_period", "one_off"} {
		if !strings.Contains(preview, kind) {
			t.Errorf("preview_trigger does not name %s", kind)
		}
	}
	for _, name := range []string{"create_task", "update_task"} {
		d := theTool(t, name).description
		if !strings.Contains(d, "preview_trigger") || strings.Contains(d, "min_per_period") {
			t.Errorf("%s has to point to preview_trigger for the trigger types", name)
		}
	}
}

func TestMarkdownFieldsSaySo(t *testing.T) {
	for name, fields := range map[string][]string{
		"save_insurance_policy": {"notes"}, "create_cost": {"notes"}, "update_cost": {"notes"},
		"save_cost_recurrence": {"notes"}, "accept_finance_suggestion": {"notes"}, "save_contact": {"notes"},
		"create_task": {"description"}, "update_task": {"description"}, "create_defect": {"descriptionMd"},
		"update_defect": {"descriptionMd", "resolutionMd"}, "set_defect_status": {"note"}, "save_room": {"notes"},
		"save_part": {"notes"}, "create_appointment": {"notes"}, "update_appointment": {"notes"},
		"add_service_log": {"descriptionMd"}, "update_service_log": {"descriptionMd"}, "add_fuel_log": {"notes"},
		"update_fuel_log": {"notes"}, "add_tire_set": {"notes"}, "update_tire_set": {"notes"},
		"create_asset": {"notes"}, "update_asset": {"notes"}, "add_asset_note": {"text"},
		"set_vehicle_details": {"notes"},
	} {
		properties := object(theTool(t, name).input).js["properties"].(map[string]any)
		for _, field := range fields {
			raw, err := json.Marshal(properties[field])
			if err != nil || !strings.Contains(strings.ToLower(string(raw)), "markdown") {
				t.Errorf("%s.%s does not say that it is Markdown", name, field)
			}
		}
	}
}
