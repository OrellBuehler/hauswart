package core

import (
	"iter"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/js"
)

// What counts as a match beside the word prefix the full-text index finds by itself: a word inside a compound ("reifen"
// in "winterreifen") and, when nothing else fits, a word with a typo. The apps have the same rules for the copy on the
// device (`SearchMatch.kt`).

const (
	searchMaxWords      = 8
	searchMaxWordLength = 64
	// Shorter words are found at the start of a word only: "öl" is inside of too much.
	searchMinInside = 3
	// The same for a word with a digit, and for a number written in groups ("2 l", "3 5").
	searchMinCode = 4
)

var searchWord = regexp.MustCompile(`[\p{L}\p{N}]+`)

func hasDigit(word string) bool { return strings.IndexFunc(word, unicode.IsNumber) >= 0 }

// foldSearch leaves the letters without case and accents, as the tokenizer of the index does.
func foldSearch(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsMark(r) {
			return -1
		}
		return r
	}, strings.ToLower(norm.NFKD.String(text)))
}

func searchWords(text string) []string {
	return searchWord.FindAllString(strings.ToLower(norm.NFKC.String(text)), -1)
}

// searchSpellings are a word as typed and, when it was typed without umlauts ("kueche"), with them ("küche"). A pair
// after a vowel stays as it is: "feuer" and "bauer" are no umlauts, so "kuechenfeuer" is "küchenfeuer".
func searchSpellings(word string) []string {
	text := []rune(js.Cut(word, searchMaxWordLength))
	var umlauts strings.Builder
	for i := 0; i < len(text); i++ {
		at := strings.IndexRune("aou", text[i])
		if at >= 0 && i+1 < len(text) && text[i+1] == 'e' && (i == 0 || !strings.ContainsRune("aeiouäöü", text[i-1])) {
			umlauts.WriteString([]string{"ä", "ö", "ü"}[at])
			i++
		} else {
			umlauts.WriteRune(text[i])
		}
	}
	if other := umlauts.String(); other != string(text) {
		return []string{string(text), other}
	}
	return []string{string(text)}
}

func foldedSpellings(word string) []string { return mapSlice(searchSpellings(word), foldSearch) }

func searchableInside(word string) bool {
	if hasDigit(word) {
		return js.Len(word) >= searchMinCode
	}
	return js.Len(word) >= searchMinInside
}

// allowedTypos: none in a number or a short word, one from 4 letters on, two from 9 on.
func allowedTypos(word string) int {
	switch n := js.Len(word); {
	case hasDigit(word) || n < 4:
		return 0
	case n < 9:
		return 1
	}
	return 2
}

// typoCounter keeps the rows of its table between the terms of a dictionary.
type typoCounter struct{ before, last, row []int }

// count is how many typos (a letter missing, added, wrong or swapped with the next) word is away from term, or from the
// part of it that fits best, so a typo is found inside a compound too. A word of 4 letters is compared with the whole
// term, because three of its letters are inside of too many words. Both are folded. -1 when that is more than most.
func (t *typoCounter) count(word, term []rune, most int) int {
	inside, width := len(word) > 4, len(term)
	if width < len(word)-most || !inside && width > len(word)+most {
		return -1
	}
	for _, row := range []*[]int{&t.before, &t.last, &t.row} {
		*row = slices.Grow((*row)[:0], width+1)[:width+1]
	}
	for j := range t.last {
		t.last[j] = 0
		if !inside {
			t.last[j] = j
		}
	}
	for i := 1; i <= len(word); i++ {
		t.row[0] = i
		best := i
		for j := 1; j <= width; j++ {
			wrong := 1
			if word[i-1] == term[j-1] {
				wrong = 0
			}
			cost := min(t.last[j]+1, t.row[j-1]+1, t.last[j-1]+wrong)
			if i > 1 && j > 1 && word[i-1] == term[j-2] && word[i-2] == term[j-1] {
				cost = min(cost, t.before[j-2]+1)
			}
			t.row[j] = cost
			best = min(best, cost)
		}
		if best > most {
			return -1
		}
		t.before, t.last, t.row = t.last, t.row, t.before
	}
	found := t.last[width]
	if inside {
		found = slices.Min(t.last)
	}
	if found > most {
		return -1
	}
	return found
}

// closestTerms are the terms closest to word when it is taken for a typo: only those with the fewest typos. Terms are
// folded, word is as typed.
func closestTerms(word string, terms iter.Seq[string]) []string {
	most := allowedTypos(word)
	if most == 0 {
		return nil
	}
	forms := mapSlice(foldedSpellings(word), func(s string) []rune { return []rune(s) })
	var closest []string
	var typos typoCounter
	for term := range terms {
		if hasDigit(term) {
			continue
		}
		letters := []rune(term)
		for _, form := range forms {
			found := typos.count(form, letters, most)
			if found < 0 {
				continue
			}
			if found < most {
				most, closest = found, nil
			}
			closest = append(closest, term)
			break
		}
	}
	return closest
}

// titleMatches says whether every word of a search text is in title, wherever in it; with similar a word may also have a
// typo.
func titleMatches(words []string, title string, similar bool) bool {
	folded := foldSearch(title)
	var terms []string
	if similar {
		terms = searchWords(folded)
	}
	for _, word := range words[:min(len(words), searchMaxWords)] {
		if !slices.ContainsFunc(foldedSpellings(word), func(form string) bool { return strings.Contains(folded, form) }) &&
			len(closestTerms(word, slices.Values(terms))) == 0 {
			return false
		}
	}
	return true
}
