package core

import (
	"regexp"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
)

const (
	searchMaxWords      = 8
	searchMaxWordLength = 64
	// Shorter numbers ("2 l", "3 5") are not looked up as one word.
	searchMinCodeLength = 4
)

var searchWord = regexp.MustCompile(`[\p{L}\p{N}]+`)

// searchTerm also matches the umlaut spelling of a word typed without ("kueche"). A pair after a vowel stays as it is:
// "feuer" and "bauer" are no umlauts, so "kuechenfeuer" finds "küchenfeuer".
func searchTerm(word string) string {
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
		return `("` + string(text) + `"* OR "` + other + `"*)`
	}
	return `"` + string(text) + `"*`
}

// ftsExpression is the FTS5 query for free text: every word (letters and digits only, so no operator or quote can get
// through) becomes a quoted prefix term, all of them must match. Several words with a digit in them may be one number
// typed with separators ("SN 12-345"), so they also match written together. "" when there is no searchable word.
func ftsExpression(text string) string {
	words := searchWord.FindAllString(strings.ToLower(norm.NFKC.String(text)), searchMaxWords)
	terms := make([]string, len(words))
	for i, word := range words {
		terms[i] = searchTerm(word)
	}
	all, code := strings.Join(terms, " AND "), strings.Join(words, "")
	if len(words) > 1 && js.Len(code) >= searchMinCodeLength && strings.IndexFunc(code, unicode.IsNumber) >= 0 {
		return "(" + all + `) OR "` + js.Cut(code, searchMaxWordLength) + `"*`
	}
	return all
}

// searchIndex are the best matches first, only of one kind unless kind is "". The index (search_fts, kept by triggers)
// holds no secret text, so neither do the snippets. A hit whose entity is gone has no URL and is dropped.
func searchIndex(c *app.Ctx, text, kind string, limit int64) ([]contract.SearchHit, error) {
	expression := ftsExpression(text)
	if expression == "" {
		return nil, nil
	}
	f := db.Filter{}
	f.Add("search_fts MATCH ?", expression)
	if kind != "" {
		f.Add("kind = ?", kind)
	}
	// The URLs are looked up over the finished list: beside the ORDER BY, SQLite would read them for other rows.
	hits, err := db.Query[contract.SearchHit](c.DB, `WITH hits AS MATERIALIZED (
		SELECT kind, ref, title, snippet(search_fts, 3, '', '', '…', 14) AS snippet FROM search_fts `+f.Where()+`
		ORDER BY bm25(search_fts, 0.0, 0.0, 6.0, 1.0) LIMIT ?)
		SELECT kind, ref, title, snippet, coalesce(CASE kind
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
		END, '') FROM hits`, append(f.Args, limit)...)
	return slices.DeleteFunc(hits, func(h contract.SearchHit) bool { return h.URL == "" }), err
}

// searchRefs are the ids of the records of a kind that match the text, best first.
func searchRefs(c *app.Ctx, kind, text string, limit int64) ([]string, error) {
	hits, err := searchIndex(c, text, kind, limit)
	return mapSlice(hits, func(h contract.SearchHit) string { return h.ID }), err
}

// Search looks through the index and, per caller, the titles of linked documents.
func Search(c *app.Ctx, q contract.SearchQuery) (contract.SearchResponse, error) {
	out := contract.SearchResponse{Items: []contract.SearchHit{}}
	kind := or(q.Type, "")
	if kind != "document" {
		hits, err := searchIndex(c, q.Q, kind, q.Limit)
		if err != nil {
			return out, err
		}
		out.Items = append(out.Items, hits...)
	}
	if kind == "" || kind == "document" {
		documents, err := searchLinkedDocuments(c, c.User.ID, q.Q, q.Limit)
		if err != nil {
			return out, err
		}
		out.Items = append(out.Items, documents...)
	}
	return out, nil
}
