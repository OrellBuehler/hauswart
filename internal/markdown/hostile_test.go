package markdown

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// Every text a person can send ends quickly, rendered or refused.
func TestHostileInput(t *testing.T) {
	fill := func(unit string, n int) string { return strings.Repeat(unit, n/len(unit)) }
	nest := func(open, close string, n int) string {
		return strings.Repeat(open, n) + "x" + strings.Repeat(close, n)
	}
	texts := []string{
		nest("[", "]", 90_000), nest("![", "]", 60_000), nest("*a ", " a*", 30_000), nest("**", "**", 45_000),
		nest("[", "](u)", 30_000), nest("<b>", "</b>", 25_000), fill("[x](javascript:y) ", MaxBytes),
		"http://a" + strings.Repeat(".", 150_000), "http://a" + strings.Repeat("&", 150_000),
		"http://a.example.org" + strings.Repeat(")", 150_000),
		strings.Repeat("> ", 90_000) + "x", strings.Repeat("- ", 90_000) + "x",
	}
	for _, unit := range []string{"*_a ", "*a ", "a* ", "**a ", "_a ", "~~a ", "a*b_c~", "[", "![", "](", "]", "[a](", "[a](<",
		"[a](x \"", "[a]", "<", "<a ", "<a x=\"", "<!--", "`", "` a ``", "- ", "> ", "1. ", "[[", "[[a]]", "&", "a\n",
		"|a", "| a |\n|---|\n", "\\", ":::\n", ":::secret\n", "http://a ", "www.a.", "www.(", "a@b.c ", "a_", "a.", "*[", "[*",
		"<div>\n", "</p>", "<p>", "- a\n", "> a\n", "  - a\n", "# a\n", "[a]: b\n", "![a](b) ", "x\n\n", "(", "<http://a ",
		"</", "<?", "<!A", "<![CDATA[", "&#1;", "[x]: <y> \"", "*a\n", "a**\n"} {
		texts = append(texts, fill(unit, 190_000)+"]a")
	}
	slowest := time.Duration(0)
	measure := func(text string) (time.Duration, error) {
		start := time.Now()
		_, err := Render(text, Options{Secrets: true})
		if _, e := PlainText(text, false); err == nil {
			err = e
		}
		return time.Since(start), err
	}
	for _, text := range texts {
		took, err := measure(text)
		// A busy machine makes one run slow, a text that really takes long is slow every time.
		for try := 0; took > 2*time.Second && try < 2; try++ {
			again, _ := measure(text)
			took = min(took, again)
		}
		slowest = max(slowest, took)
		if took > 500*time.Millisecond {
			t.Logf("slow %.30q (%d bytes) %v %v", text, len(text), took, err)
		}
		if took > 2*time.Second || err != nil && !errors.Is(err, ErrTooComplex) {
			t.Errorf("%.20q… (%d bytes) took %v: %v", text, len(text), took, err)
		}
	}
	t.Log("slowest", slowest)
}

func TestLimits(t *testing.T) {
	if _, err := Render(strings.Repeat("*_a ", 45_000), Options{}); !errors.Is(err, ErrTooComplex) {
		t.Error("marks:", err)
	}
	if _, err := Render(strings.Repeat("a", MaxBytes+1), Options{}); !errors.Is(err, ErrTooLarge) {
		t.Error("size:", err)
	}
	// Long documents as people write them stay far from the budget.
	document := strings.Repeat("## Raum\n\n- **Gerät**: _Pumpe_, siehe [Anleitung](https://example.org/a) und *Hinweis*\n", 2_000)
	if _, err := Render(document, Options{}); err != nil {
		t.Error("long document:", err)
	}
}

func TestLimitNesting(t *testing.T) {
	deep := strings.Repeat("- ", 30) + "x"
	for text, want := range map[string]string{
		deep: `\` + deep, "a\n" + deep + "\nb": "a\n\\" + deep + "\nb", "- - a": "- - a",
	} {
		if got := limitNesting(text); got != want {
			t.Errorf("%q: %q", text, got)
		}
	}
}
