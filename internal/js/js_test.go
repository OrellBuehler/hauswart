package js

import "testing"

func TestNameKey(t *testing.T) {
	composed, decomposed := "\u00dcnal", "U\u0308nal"
	for name, want := range map[string]string{
		"Ben": "ben", "  Ben ": "ben", "BEN": "ben", composed: "\u00fcnal", decomposed: "\u00fcnal", "  \u00dcNAL ": "\u00fcnal",
		"Stra\u00dfe": "stra\u00dfe", "STRASSE": "strasse", "\u0130stanbul": "i\u0307stanbul", "": "",
	} {
		if got := NameKey(name); got != want {
			t.Errorf("%+q: %+q, not %+q", name, got, want)
		}
	}
}
