package core

import (
	"slices"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// Five recorded searches are left out: their hits tie in rank or come from an updated asset, and a replay builds the
// index anew, in another order and without what only the update writes into it.
func TestSearchAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/search.json.gz", map[string]any{
		"ftsExpression": func(_ *app.Ctx, text string) *string { return filled(new(ftsExpression(text, nil))) },
		"search": func(c *app.Ctx, q contract.SearchQuery) ([]contract.SearchHit, error) {
			kind, costs := or(q.Type, ""), or(q.Costs, false)
			hits, err := searchIndex(c, q.Q, kind, q.Limit, costs)
			if err != nil || kind != "" || !costs {
				return hits, err
			}
			found, err := searchCosts(c, q.Q, q.Limit)
			return append(hits, found...), err
		},
		"searchRefs": func(c *app.Ctx, kind, text string, limit *int64) ([]string, error) {
			return searchRefs(c, kind, text, or(limit, 500))
		},
	})
}

func TestSearchMatchAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/search-match.json.gz", map[string]any{
		"allowedTypos":     allowedTypos,
		"closestTerms":     func(word string, terms []string) []string { return closestTerms(word, slices.Values(terms)) },
		"fold":             foldSearch,
		"searchableInside": searchableInside,
		"spellings":        searchSpellings,
		"titleMatches":     titleMatches,
		"typos": func(word, term string, most int) *int {
			if n := new(typoCounter).count([]rune(word), []rune(term), most); n >= 0 {
				return &n
			}
			return nil
		},
		"wordsOf": searchWords,
	}, "hasDigit")
}
