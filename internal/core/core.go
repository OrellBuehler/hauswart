// Package core is the domain logic: everything the API, the MCP server and the background jobs do. The domains refer to
// each other in circles, so they share one package; a file belongs to the domain its name starts with. What needs no
// database (the due-date engine, money, files, markdown, ...) has a package of its own.
//
// A service takes the context first, returns the types of the contract and app errors, and reads and writes inside one
// c.Tx when it does both. Nothing here knows a connected system by name: adapters register with the seams in seams.go.
package core

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func ptr[T any](v T) *T { return &v }

// or is *p, or the fallback when p is nil.
func or[T any](p *T, fallback T) T {
	if p == nil {
		return fallback
	}
	return *p
}

// same compares two optional values.
func same[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// filled is p unless it is nil or empty.
func filled(p *string) *string {
	if p == nil || *p == "" {
		return nil
	}
	return p
}

// byID indexes rows.
func byID[T any](items []T, id func(T) string) map[string]T {
	out := make(map[string]T, len(items))
	for _, item := range items {
		out[id(item)] = item
	}
	return out
}

func mapSlice[A, B any](items []A, f func(A) B) []B {
	out := make([]B, len(items))
	for i, item := range items {
		out[i] = f(item)
	}
	return out
}

// distinct keeps the first of each value.
func distinct[T comparable](items []T) []T {
	seen := make(map[T]bool, len(items))
	out := make([]T, 0, len(items))
	for _, item := range items {
		if !seen[item] {
			seen[item] = true
			out = append(out, item)
		}
	}
	return out
}

func some[T any](v T) schema.Opt[T] { return schema.Some(v) }

// orNotFound is the error of a query, or the 404 when there was none and so no row.
func orNotFound(err error, what string) error {
	if err != nil {
		return err
	}
	return app.NotFound(what)
}

// paginate cuts a page out of a sorted list and turns its rows into what the API shows.
func paginate[A, B any](items []A, cursor *string, limit int64, f func(A) B) (contract.Page[B], error) {
	page, err := app.Paginate(items, cursor, limit)
	return contract.Page[B]{Items: mapSlice(page.Items, f), NextCursor: page.NextCursor}, err
}

// deleteByID deletes a row; none is a 404.
func deleteByID[T any](c *app.Ctx, id, what string) error {
	n, err := db.Delete[T](c.DB, "WHERE id = ?", id)
	if err != nil || n == 0 {
		return orNotFound(err, what)
	}
	return nil
}

const maxSlug = 64

var (
	transliterate = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "ß", "ss", "æ", "ae", "œ", "oe", "ø", "o", "å", "a")
	notSlug       = regexp.MustCompile(`[^a-z0-9]+`)
)

// withoutMarks takes the accents off the letters.
func withoutMarks(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 0x300 && r <= 0x36f {
			return -1
		}
		return r
	}, norm.NFKD.String(s))
}

// Slugify: `Küche & Bad` becomes `kueche-bad`. Never empty.
func Slugify(name string) string {
	slug := strings.Trim(notSlug.ReplaceAllString(withoutMarks(transliterate.Replace(strings.ToLower(name))), "-"), "-")
	if len(slug) > maxSlug-6 {
		slug = strings.TrimRight(slug[:maxSlug-6], "-")
	}
	if slug == "" {
		return "item"
	}
	return slug
}

// uniqueSlug is `base`, then `base-2`, `base-3`, ... until `taken` says it is free.
func uniqueSlug(base string, taken func(slug string) (bool, error)) (string, error) {
	for n := 1; ; n++ {
		slug := base
		if n > 1 {
			slug += "-" + strconv.Itoa(n)
		}
		if used, err := taken(slug); err != nil || !used {
			return slug, err
		}
	}
}

// slugIn is a free slug of the table for a name, or the given one when it is free (else a conflict with the message).
func slugIn[T any](c *app.Ctx, given *string, name, taken string) (string, error) {
	used := func(slug string) (bool, error) {
		n, err := db.Count[T](c.DB, "WHERE slug = ?", slug)
		return n > 0, err
	}
	if given == nil || *given == "" {
		return uniqueSlug(Slugify(name), used)
	}
	if is, err := used(*given); err != nil {
		return "", err
	} else if is {
		return "", app.Conflict(taken)
	}
	return *given, nil
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// likePattern finds the text anywhere: `lower(column) LIKE ? ESCAPE '\'`. SQLite's lower() only knows ASCII, as before.
func likePattern(text string) string { return "%" + likeEscaper.Replace(strings.ToLower(text)) + "%" }

// codeKey is a number for comparing (serial number, barcode, plate): "SN 12-34" and "sn1234" are one.
func codeKey(code string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return r
		}
		return -1
	}, strings.ToLower(code))
}

// exists says whether the table has the id.
func exists[T any](c *app.Ctx, id string) (bool, error) {
	n, err := db.Count[T](c.DB, "WHERE id = ?", id)
	return n > 0, err
}

// assertExists is a 404 when the table does not have the id.
func assertExists[T any](c *app.Ctx, id, what string) error {
	ok, err := exists[T](c, id)
	if err != nil || !ok {
		return orNotFound(err, what)
	}
	return nil
}

// refer checks a reference of a request: nothing to say about no id, else the row has to exist.
func refer[T any](c *app.Ctx, id *string, field, message string) error {
	if id == nil || *id == "" {
		return nil
	}
	if ok, err := exists[T](c, *id); err != nil {
		return err
	} else if !ok {
		return app.InvalidField(field, message)
	}
	return nil
}

func referRoom(c *app.Ctx, id *string) error {
	return refer[row.Room](c, id, "roomId", "Room does not exist")
}

// archivedAt is when something was archived: it keeps the first time, nil once it is restored.
func archivedAt(c *app.Ctx, archived bool, before *dates.Instant) *dates.Instant {
	switch {
	case !archived:
		return nil
	case before != nil:
		return before
	}
	return ptr(c.Instant())
}
