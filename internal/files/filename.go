package files

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const (
	maxNameLength = 120
	maxExtLength  = 10
)

// unsafeRune: C0 and C1 controls, bidi controls and overrides, zero-width characters, word joiners and invisible
// operators, line and paragraph separators, the byte order mark.
func unsafeRune(r rune) bool {
	return r <= 0x1f || r >= 0x7f && r <= 0x9f || r == 0x61c || r >= 0x200b && r <= 0x200f ||
		r >= 0x2028 && r <= 0x202e || r >= 0x2060 && r <= 0x2064 || r >= 0x2066 && r <= 0x2069 || r == 0xfeff
}

func dotOrSpace(r rune) bool { return r == '.' || unicode.IsSpace(r) }

func windowsReserved(base string) bool {
	b := strings.ToLower(base)
	if b == "con" || b == "prn" || b == "aux" || b == "nul" {
		return true
	}
	return len(b) == 4 && (b[:3] == "com" || b[:3] == "lpt") && b[3] >= '1' && b[3] <= '9'
}

// SanitizeFilename makes an uploaded name safe to store and to put into Content-Disposition; fallback when nothing
// usable is left.
func SanitizeFilename(name, fallback string) string {
	value := strings.Map(func(r rune) rune {
		if unsafeRune(r) {
			return -1
		}
		return r
	}, norm.NFC.String(strings.ToValidUTF8(name, "\uFFFD")))
	value = value[strings.LastIndexAny(value, `\/`)+1:]
	var b strings.Builder
	space := false
	for _, r := range value {
		if unicode.IsSpace(r) {
			space = true
			continue
		}
		if space {
			b.WriteByte(' ')
			space = false
		}
		if strings.ContainsRune(`<>:"|?*`, r) {
			r = '_'
		}
		b.WriteRune(r)
	}
	value = strings.TrimFunc(b.String(), dotOrSpace)

	base, ext := value, ""
	if dot := strings.LastIndexByte(value, '.'); dot > 0 && utf8.RuneCountInString(value[dot:])-1 <= maxExtLength {
		base, ext = value[:dot], value[dot:]
	}
	if runes := []rune(base); len(runes) > maxNameLength-utf8.RuneCountInString(ext) {
		base = string(runes[:maxNameLength-utf8.RuneCountInString(ext)])
	}
	base = strings.TrimRightFunc(base, dotOrSpace)
	if windowsReserved(base) {
		base = "_" + base
	}
	if base == "" {
		return fallback
	}
	return base + ext
}

var knownExtensions = []string{
	"jpg", "jpeg", "jpe", "jfif", "png", "webp", "gif", "heic", "heif", "avif", "svg", "bmp", "tif", "tiff", "pdf",
	"html", "htm",
}

// WithExtension makes the extension of a sanitized name match the type: ext or an alias stays, another media extension
// is replaced, anything else stays and ext is appended.
func WithExtension(filename, ext string, aliases ...string) string {
	dot := strings.LastIndexByte(filename, '.')
	current := ""
	if dot > 0 {
		current = strings.ToLower(filename[dot+1:])
	}
	if current == ext || slices.Contains(aliases, current) {
		return filename
	}
	if slices.Contains(knownExtensions, current) {
		filename = filename[:dot]
	}
	return filename + "." + ext
}

var umlauts = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "Ä", "Ae", "Ö", "Oe", "Ü", "Ue", "ß", "ss")

func asciiFallback(name string) string {
	var b strings.Builder
	for _, r := range norm.NFKD.String(umlauts.Replace(name)) {
		switch {
		case r >= 0x300 && r <= 0x36f:
		case r > 0xffff:
			b.WriteString("__")
		case r < 0x20 || r > 0x7e || r == '"' || r == '\\' || r == '%':
			b.WriteByte('_')
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// encodeRFC5987 percent-encodes all but letters, digits and -_.~
func encodeRFC5987(value string) string {
	var b strings.Builder
	for _, c := range []byte(value) {
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("-_.~", c) >= 0 {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

// ContentDisposition is the header with an ASCII filename and an RFC 5987 filename* for the real one; disposition is
// inline or attachment. Any name is safe to pass.
func ContentDisposition(disposition, filename string) string {
	safe := SanitizeFilename(filename, "file")
	return disposition + `; filename="` + asciiFallback(safe) + `"; filename*=UTF-8''` + encodeRFC5987(safe)
}
