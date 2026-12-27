package core

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
)

// More of them would make the expression slow and say nothing about what was meant.
const searchMaxTerms = 100

// ftsExpression is the FTS5 query for free text: every word (letters and digits only, so no operator or quote can get
// through) becomes a quoted prefix term, all of them must match. A word with "ae", "oe" or "ue" may stand for an umlaut
// and matches both spellings. Several words with a digit in them may be one number typed with separators ("SN 12-345"),
// so they also match written together. expand adds terms a word may stand for as well. "" when there is no word.
func ftsExpression(text string, expand func(word string) []string) string {
	words := searchWords(text)
	if len(words) == 0 {
		return ""
	}
	words = words[:min(len(words), searchMaxWords)]
	anyOf := func(word string, forms []string) string {
		terms := make([]string, len(forms))
		for i, form := range forms {
			terms[i] = `"` + form + `"*`
		}
		if expand != nil {
			for _, term := range expand(word) {
				terms = append(terms, `"`+term+`"`)
			}
		}
		if len(terms) > 1 {
			return "(" + strings.Join(terms, " OR ") + ")"
		}
		return terms[0]
	}
	terms := make([]string, len(words))
	for i, word := range words {
		terms[i] = anyOf(word, searchSpellings(word))
	}
	all, code := strings.Join(terms, " AND "), strings.Join(words, "")
	if len(words) > 1 && js.Len(code) >= searchMinCode && hasDigit(code) {
		return "(" + all + ") OR " + anyOf(code, []string{js.Cut(code, searchMaxWordLength)})
	}
	return all
}

// searchLoosely runs the searches for a text, strict to loose, until limit hits are found: words that begin with what
// was typed, then words that have it inside ("reifen" in "Winterreifen"), then, for a word that is nowhere in the index,
// the words closest to it when it is taken for a typo. The last one runs only while nothing was found, so a typo never
// adds to the hits of a word that exists. Each hit is there once, those of the strict searches first.
func searchLoosely(c *app.Ctx, text string, limit int64, run func(expression string) ([]searchRow, error)) ([]contract.SearchHit, error) {
	var hits []contract.SearchHit
	seen := map[string]bool{}
	add := func(expression string) error {
		rows, err := run(expression)
		for _, r := range rows {
			if seen[r.ID] {
				continue
			}
			seen[r.ID] = true
			hit := contract.SearchHit{Type: r.Type, ID: r.ID, Title: r.Title, Snippet: r.Snippet, URL: r.URL}
			if r.AmountMinor != nil {
				hit.Cost = &contract.SearchHitCost{AmountMinor: *r.AmountMinor, Currency: *r.Currency, Date: r.Date}
			}
			hits = append(hits, hit)
		}
		return err
	}
	strict := ftsExpression(text, nil)
	if strict == "" {
		return nil, nil
	}
	if err := add(strict); err != nil {
		return nil, err
	}
	if int64(len(hits)) < limit {
		vocabulary, err := db.Query[string](c.DB, "SELECT term FROM search_vocab")
		if err != nil {
			return nil, err
		}
		containing := func(word string) (terms []string) {
			if searchableInside(word) {
				forms := foldedSpellings(word)
				for _, term := range vocabulary {
					if slices.ContainsFunc(forms, func(form string) bool { return strings.Contains(term, form) }) {
						terms = append(terms, term)
					}
				}
			}
			return terms
		}
		shortest := func(terms []string) []string {
			slices.SortStableFunc(terms, func(a, b string) int { return js.Len(a) - js.Len(b) })
			return terms[:min(len(terms), searchMaxTerms)]
		}
		inside := ftsExpression(text, func(word string) []string { return shortest(containing(word)) })
		if inside != strict {
			if err := add(inside); err != nil {
				return nil, err
			}
		}
		if len(hits) == 0 {
			similar := ftsExpression(text, func(word string) []string {
				if terms := containing(word); len(terms) > 0 {
					return shortest(terms)
				}
				return shortest(closestTerms(word, slices.Values(vocabulary)))
			})
			if similar != inside {
				if err := add(similar); err != nil {
					return nil, err
				}
			}
		}
	}
	// A hit whose entity is gone (an index row should never outlive it) has no address.
	hits = slices.DeleteFunc(hits[:min(int64(len(hits)), limit)], func(h contract.SearchHit) bool { return h.URL == "" })
	return hits, nil
}

type searchRow struct {
	Type, ID, Title, Snippet, URL string
	AmountMinor                   *int64
	Currency, Date                *string
}

// searchIndex are the best matches first, without the cost entries unless they are the kind asked for, and without the
// recurring costs unless costs is set or they are. The index (search_fts, kept by triggers) holds no secret text, so
// neither do the snippets.
func searchIndex(c *app.Ctx, text, kind string, limit int64, costs bool) ([]contract.SearchHit, error) {
	if kind == "cost" {
		return searchCosts(c, text, limit)
	}
	f := db.Filter{}
	f.Add("search_fts MATCH ?", "")
	switch {
	case kind != "":
		f.Add("kind = ?", kind)
	case costs:
		f.Add("kind <> 'cost'")
	default:
		f.Add("kind NOT IN ('cost', 'recurring_cost')")
	}
	args := append(f.Args, limit)
	return searchLoosely(c, text, limit, func(expression string) ([]searchRow, error) {
		args[0] = expression
		// The URLs are looked up over the finished list: beside the ORDER BY, SQLite would read them for other rows.
		return db.Query[searchRow](c.DB, `WITH hits AS MATERIALIZED (
			SELECT kind, ref, title, snippet(search_fts, 3, '', '', '…', 14) AS snippet FROM search_fts `+f.Where()+`
			ORDER BY bm25(search_fts, 0.0, 0.0, 6.0, 1.0) LIMIT ?)
			SELECT kind, ref, hits.title, snippet, coalesce(CASE kind
			WHEN 'page' THEN '/docs/' || (SELECT slug FROM doc_pages WHERE id = ref)
			WHEN 'asset' THEN '/assets/' || (SELECT id FROM assets WHERE id = ref)
			WHEN 'room' THEN '/rooms/' || (SELECT id FROM rooms WHERE id = ref)
			WHEN 'task' THEN '/tasks/' || (SELECT id FROM tasks WHERE id = ref)
			WHEN 'defect' THEN '/defects/' || (SELECT id FROM defects WHERE id = ref)
			WHEN 'part' THEN '/parts/' || (SELECT id FROM parts WHERE id = ref)
			WHEN 'contact' THEN '/contacts/' || (SELECT id FROM contacts WHERE id = ref)
			WHEN 'asset_hint' THEN '/assets/' || (SELECT asset_id FROM asset_hints WHERE id = ref)
			WHEN 'insurance_policy' THEN '/insurance/' || (SELECT id FROM insurance_policies WHERE id = ref)
			WHEN 'appointment' THEN '/appointments/' || (SELECT id FROM appointments WHERE id = ref)
			WHEN 'recurring_cost' THEN '/costs/recurring/' || r.id
			END, ''), r.amount_minor, r.currency, NULL
			FROM hits LEFT JOIN cost_recurrences r ON kind = 'recurring_cost' AND r.id = ref`, args...)
	})
}

// searchCosts are cost entries, the newest first: many carry the same title (a shop, a bill), so how well the text fits
// says little. They have a limit of their own, because a household has far more of them than of anything else and they
// would push the rest out.
func searchCosts(c *app.Ctx, text string, limit int64) ([]contract.SearchHit, error) {
	return searchLoosely(c, text, limit, func(expression string) ([]searchRow, error) {
		return db.Query[searchRow](c.DB, `SELECT kind, ref, search_fts.title, snippet(search_fts, 3, '', '', '…', 14), '/costs/' || ref,
			c.amount_minor, c.currency, c.date
			FROM search_fts JOIN cost_entries c ON c.id = ref WHERE search_fts MATCH ? AND kind = 'cost'
			ORDER BY c.date DESC, c.created_at DESC, c.id LIMIT ?`, expression, limit)
	})
}

// searchBudgets are the budgets whose name has every word of text in it. They have no text of their own: the name is
// that of a category in the caller's language and of a book, so they are not in the full-text index.
func searchBudgets(c *app.Ctx, text string, limit int64, similar bool) ([]contract.SearchHit, error) {
	words := searchWords(text)
	if len(words) == 0 {
		return nil, nil
	}
	budgets, err := costBudgets(c, "")
	var hits []contract.SearchHit
	for _, b := range budgets {
		title := budgetName(b, c.User.Locale)
		if int64(len(hits)) < limit && titleMatches(words, title, similar) {
			hits = append(hits, contract.SearchHit{Type: "budget", ID: b.ID, Title: title, Snippet: i18n.T(c.User.Locale, "budget_period_"+b.Period),
				URL: "/costs/budgets", Cost: &contract.SearchHitCost{AmountMinor: b.AmountMinor, Currency: b.Currency}})
		}
	}
	return hits, err
}

// searchRefs are the ids of the records of a kind that match the text, best first.
func searchRefs(c *app.Ctx, kind, text string, limit int64) ([]string, error) {
	hits, err := searchIndex(c, text, kind, limit, false)
	return mapSlice(hits, func(h contract.SearchHit) string { return h.ID }), err
}

// Search looks through the index, the names of the budgets and, per caller, the titles of linked documents. A typo is
// only looked for while there is nothing without one. Kinds that came with costs are left out unless they are asked for:
// a caller that does not ask may not know them.
func Search(c *app.Ctx, q contract.SearchQuery) (contract.SearchResponse, error) {
	kind, costs := or(q.Type, ""), or(q.Costs, false)
	hits := []contract.SearchHit{}
	add := func(found []contract.SearchHit, err error) error {
		hits = append(hits, found...)
		return err
	}
	if kind != "document" && kind != "budget" {
		if err := add(searchIndex(c, q.Q, kind, q.Limit, costs)); err != nil {
			return contract.SearchResponse{}, err
		}
		if kind == "" && costs {
			if err := add(searchCosts(c, q.Q, q.Limit)); err != nil {
				return contract.SearchResponse{}, err
			}
		}
	}
	for _, similar := range []bool{false, true} {
		if kind == "budget" || kind == "" && costs {
			if err := add(searchBudgets(c, q.Q, q.Limit, similar)); err != nil {
				return contract.SearchResponse{}, err
			}
		}
		if kind == "" || kind == "document" {
			if err := add(searchLinkedDocuments(c, c.User.ID, q.Q, q.Limit, similar)); err != nil {
				return contract.SearchResponse{}, err
			}
		}
		if len(hits) > 0 {
			break
		}
	}
	return contract.SearchResponse{Items: hits}, nil
}
