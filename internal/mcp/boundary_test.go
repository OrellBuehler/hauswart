package mcp

import (
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// The MCP server is a client of the API like any other: what it knows of the household it asks there, so it is built on
// no package that reads the database or serves a request. Only the server's handler and the programs use it.
func TestOnlyTalksToTheAPI(t *testing.T) {
	const module = "github.com/orellbuehler/hauswart/"
	list := func(args ...string) []string {
		t.Helper()
		out, err := exec.Command("go", append([]string{"list"}, args...)...).Output()
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(strings.TrimSpace(string(out)), "\n")
	}
	allowed := []string{"internal/mcp", "internal/clock", "internal/contract", "internal/dates", "internal/js",
		"internal/logs", "internal/schema"}
	for _, dependency := range list("-deps", ".") {
		if name, ours := strings.CutPrefix(dependency, module); ours && !slices.Contains(allowed, name) {
			t.Errorf("the MCP server is built on %s", name)
		}
	}
	users := []string{"cmd/hauswart", "cmd/testserver", "internal/api"}
	for _, line := range list("-f", `{{.ImportPath}} {{join .Imports " "}}`, module+"...") {
		imports := strings.Fields(line)
		if name := strings.TrimPrefix(imports[0], module); slices.Contains(imports[1:], module+"internal/mcp") && !slices.Contains(users, name) {
			t.Errorf("%s imports the MCP server", name)
		}
	}
}
