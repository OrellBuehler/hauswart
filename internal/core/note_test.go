package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestNotesAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/note.json.gz", map[string]any{
		"plainNoteHtml": plainNoteHTML,
	}, "noteHtml", "renderNote", "withNoteHtml", // recorded with a renderer that the tests replace
		"clearNoteCache", "noteCacheSize") // test hooks of the cache
}
