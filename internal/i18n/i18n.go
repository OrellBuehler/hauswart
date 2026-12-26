// Package i18n renders the messages of messages/{de,en}.json, the same ones the web app and the mobile apps show.
package i18n

import (
	"encoding/json/v2"
	"fmt"
	"strings"
	"sync"

	hauswart "github.com/orellbuehler/hauswart"
	"github.com/orellbuehler/hauswart/internal/js"
)

// Args are the values of a message's placeholders.
type Args map[string]any

var catalogs = map[string]func() map[string]string{
	"de": sync.OnceValue(func() map[string]string { return load("de") }),
	"en": sync.OnceValue(func() map[string]string { return load("en") }),
}

func load(locale string) map[string]string {
	text, err := hauswart.Messages.ReadFile("messages/" + locale + ".json")
	if err != nil {
		panic(err)
	}
	out := map[string]string{}
	if err := json.Unmarshal(text, &out); err != nil {
		panic(err)
	}
	return out
}

// Locale is the locale if there are messages in it, else German.
func Locale(locale string) string {
	if _, ok := catalogs[locale]; ok {
		return locale
	}
	return "de"
}

// Has says whether there is a message of this key.
func Has(key string) bool { _, ok := catalogs["de"]()[key]; return ok }

// T is a message in a locale. A key nobody wrote a message for panics: it is a mistake of the program.
func T(locale, key string, args ...Args) string {
	text, ok := catalogs[Locale(locale)]()[key]
	if !ok {
		panic("no message " + key)
	}
	values := Args{}
	for _, a := range args {
		for k, v := range a {
			values[k] = v
		}
	}
	p := parser{text: text, args: values}
	return p.render()
}

func toText(v any) string {
	switch v := v.(type) {
	case string:
		return v
	case float64:
		return js.String(v)
	case *string:
		if v == nil {
			return "null"
		}
		return *v
	}
	return fmt.Sprint(v)
}

type parser struct {
	text string
	at   int
	args Args
}

func (p *parser) render() string {
	var b strings.Builder
	p.write(&b, "")
	return b.String()
}

// write renders up to the end or the closing brace of a branch; number is what # stands for in a plural. A nil builder
// only skips.
func (p *parser) write(b *strings.Builder, number string) {
	for p.at < len(p.text) {
		c := p.text[p.at]
		switch {
		case c == '}':
			return
		case c == '{':
			p.at++
			p.placeholder(b, number)
		case c == '\'' && p.quoted(b):
		case c == '#' && number != "":
			p.at++
			put(b, number)
		default:
			p.at++
			if b != nil {
				b.WriteByte(c)
			}
		}
	}
}

func put(b *strings.Builder, s string) {
	if b != nil {
		b.WriteString(s)
	}
}

// quoted: ” is an apostrophe, and one before a brace quotes the text up to the next.
func (p *parser) quoted(b *strings.Builder) bool {
	rest := p.text[p.at+1:]
	switch {
	case strings.HasPrefix(rest, "'"):
		p.at += 2
		put(b, "'")
		return true
	case strings.HasPrefix(rest, "{"), strings.HasPrefix(rest, "}"):
		end := strings.IndexByte(rest, '\'')
		if end < 0 {
			end = len(rest)
		}
		put(b, rest[:end])
		p.at = min(p.at+end+2, len(p.text))
		return true
	}
	return false
}

func (p *parser) until(stops string) string {
	start := p.at
	for p.at < len(p.text) && !strings.ContainsRune(stops, rune(p.text[p.at])) {
		p.at++
	}
	return strings.TrimSpace(p.text[start:p.at])
}

func (p *parser) placeholder(b *strings.Builder, number string) {
	name := p.until(",}")
	value := p.args[name]
	if p.text[p.at] == '}' {
		p.at++
		if b != nil {
			put(b, toText(value))
		}
		return
	}
	p.at++
	kind := p.until(",}")
	p.at++
	if kind == "plural" {
		number = toText(value)
	}
	wanted := []string{toText(value), "other"}
	if kind == "plural" {
		wanted = []string{"=" + toText(value), category(value), "other"}
	}
	branches := map[string]int{}
	for {
		label := p.until("{}")
		if p.at >= len(p.text) || p.text[p.at] == '}' {
			p.at++
			break
		}
		p.at++
		branches[label] = p.at
		p.write(nil, number)
		p.at++
	}
	if b == nil {
		return
	}
	end := p.at
	for _, label := range wanted {
		if at, ok := branches[label]; ok {
			p.at = at
			p.write(b, number)
			break
		}
	}
	p.at = end
}

// category is the plural of a number in German and English.
func category(v any) string {
	if toText(v) == "1" {
		return "one"
	}
	return "other"
}
