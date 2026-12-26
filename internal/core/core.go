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

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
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

const maxSlug = 64

var (
	transliterate = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "ß", "ss", "æ", "ae", "œ", "oe", "ø", "o", "å", "a")
	notSlug       = regexp.MustCompile(`[^a-z0-9]+`)
)

// Slugify: `Küche & Bad` becomes `kueche-bad`. Never empty.
func Slugify(name string) string {
	lowered := transliterate.Replace(strings.ToLower(name))
	// A combining mark goes, whatever it stood on stays.
	plain, _, err := transform.String(transform.Chain(norm.NFKD, runes.Remove(runes.Predicate(func(r rune) bool {
		return r >= 0x300 && r <= 0x36f
	}))), lowered)
	if err != nil {
		plain = lowered
	}
	slug := strings.Trim(notSlug.ReplaceAllString(plain, "-"), "-")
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
