package collate

import (
	"slices"
	"testing"
)

func TestCompare(t *testing.T) {
	want := []string{"", "_x", "/x", "1", "a-b", "A1", "ab", "apfel", "Apfel", "Äpfel", "Straße", "Zug", "zurich", "Zürich"}
	got := slices.Clone(want)
	slices.Reverse(got)
	slices.SortStableFunc(got, Compare)
	if !slices.Equal(got, want) {
		t.Errorf("%q", got)
	}
}
