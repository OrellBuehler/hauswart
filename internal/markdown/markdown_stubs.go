// Package markdown is the renderer of the documentation port; until it is there, these are stand-ins for what is used.
package markdown

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	ErrTooLarge   = errors.New("markdown exceeds the size that is rendered")
	ErrTooComplex = errors.New("too_complex")
)

type Options struct {
	Comment bool
	Secrets bool
	// The address of `attachment:<id>` and of `[[slug]]`; "" (or a nil function) when there is nothing to link to.
	AttachmentURL, PageURL func(string) string
}

// Render gives the sanitised HTML of a text.
func Render(md string, o Options) (string, error) {
	panic("not ported: docs/markdown.ts renderMarkdown")
}

var entity = regexp.MustCompile(`(?i)&(amp|lt|gt|quot|apos|nbsp|#39|#x27|#\d{1,7}|#x[0-9a-f]{1,6});`)

// DecodeEntities reads the few character references a rendering writes, and numeric ones.
func DecodeEntities(s string) string {
	return entity.ReplaceAllStringFunc(s, func(m string) string {
		switch name := strings.ToLower(m[1 : len(m)-1]); name {
		case "amp":
			return "&"
		case "lt":
			return "<"
		case "gt":
			return ">"
		case "quot":
			return `"`
		case "apos", "#39", "#x27":
			return "'"
		case "nbsp":
			return " "
		default:
			base, digits := 10, name[1:]
			if strings.HasPrefix(name, "#x") {
				base, digits = 16, name[2:]
			}
			code, err := strconv.ParseInt(digits, base, 32)
			if err != nil || !utf8.ValidRune(rune(code)) {
				return ""
			}
			return string(rune(code))
		}
	})
}
