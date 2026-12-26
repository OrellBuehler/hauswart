package i18n

import "testing"

func TestRender(t *testing.T) {
	for _, c := range []struct {
		text string
		args Args
		want string
	}{
		{"{n, plural, one {1 Tag} other {{n} Tage}}", Args{"n": 1}, "1 Tag"},
		{"in {n, plural, one {# Tag} other {# Tagen}}!", Args{"n": int64(3)}, "in 3 Tagen!"},
		{"{pos, select, 1 {letzten Tag} other {{pos}.-letzten Tag}}", Args{"pos": 1}, "letzten Tag"},
		{"{pos, select, 1 {letzten Tag} other {{pos}.-letzten Tag}}", Args{"pos": 3}, "3.-letzten Tag"},
		{"The counter's value, {name}", Args{"name": "x"}, "The counter's value, x"},
		{"Mangel #{number}", Args{"number": 7}, "Mangel #7"},
		{"{a, plural, =0 {none} other {{b, plural, one {one b} other {bs}}}}", Args{"a": 2, "b": 1}, "one b"},
		{"use '{braces}' and it''s", nil, "use {braces} and it's"},
	} {
		p := parser{text: c.text, args: c.args}
		if got := p.render(); got != c.want {
			t.Errorf("%s: %q, wanted %q", c.text, got, c.want)
		}
	}
	if got := T("en", "form_more_filled", Args{"count": 2}); got != "2 filled in" {
		t.Error(got)
	}
}
