package core

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var adapters = []string{"internal/homeassistant", "internal/kept", "internal/paperless"}

// Everything works without the connected systems: only the programs wire them in, and they come in through the seams.
func TestAdaptersAreOptional(t *testing.T) {
	const module = "github.com/orellbuehler/hauswart/"
	out, err := exec.Command("go", "list", "-f", `{{.ImportPath}} {{join .Imports " "}}`, module+"...").Output()
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(out)) {
		imports := strings.Fields(strings.ReplaceAll(line, module, ""))
		name, imports := imports[0], imports[1:]
		adapter := slices.Contains(adapters, name)
		for _, imported := range imports {
			if slices.Contains(adapters, imported) && !strings.HasPrefix(name, "cmd/") {
				t.Errorf("%s imports the adapter %s", name, imported)
			}
			if adapter && slices.Contains([]string{"internal/api", "internal/web", "internal/mcp"}, imported) {
				t.Errorf("the adapter %s imports %s", name, imported)
			}
		}
	}
}

func TestCoreNamesNoConnectedSystem(t *testing.T) {
	system := regexp.MustCompile(`(?i:paperless|home\s?assistant)|\bKept\b|"kept"`)
	for _, dir := range []string{".", "../api", "../app", "../engine", "../web"} {
		files, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil || len(files) == 0 {
			t.Fatalf("%s: %d files, %v", dir, len(files), err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			source, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			if found := system.Find(source); found != nil {
				t.Errorf("%s names %s", file, found)
			}
		}
	}
}
