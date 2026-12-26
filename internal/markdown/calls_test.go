package markdown

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

type recordedOptions struct {
	Audience       string `json:"audience"`
	Profile        string `json:"profile"`
	IncludeSecrets bool   `json:"includeSecrets"`
}

// Left out of the recording: what only the TypeScript has (the 2048 byte limit of the synchronous functions, a cut plain
// text, a mocked parser) and one deeply nested list whose text differs in the indentation of continuation lines.
func TestCallsAgainstTypeScript(t *testing.T) {
	render := func(md string, o recordedOptions) (string, error) {
		return Render(md, Options{Comment: o.Profile == "comment", Secrets: o.Audience == "member"})
	}
	plain := func(md string, o recordedOptions) (string, error) { return PlainText(md, o.IncludeSecrets) }
	headings := func(md string, o recordedOptions) ([]Heading, error) { return Headings(md, o.IncludeSecrets) }
	golden.Replay(t, "testdata/calls.json.gz", map[string]any{
		"renderMarkdown": render, "renderMarkdownAsync": render,
		"extractPlainText": plain, "extractPlainTextAsync": plain,
		"extractHeadings": headings, "extractHeadingsAsync": headings,
	})
}
