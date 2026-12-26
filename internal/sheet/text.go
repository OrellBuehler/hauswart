package sheet

import (
	"bytes"
	"encoding/binary"
	"math"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/js"
)

/*
 * Text is read and cut the way the TypeScript parser did it: lengths are UTF-16 units. A character reference or an
 * _xHHHH_ code can name half of a surrogate pair; such a half is kept as its three bytes until joinPairs puts two
 * halves together or replaces a lone one.
 */

var utf8BOM = []byte{0xef, 0xbb, 0xbf}

// decodeUTF8 is TextDecoder("utf-8"): a leading byte order mark goes, every ill-formed sequence becomes one U+FFFD.
func decodeUTF8(b []byte) string {
	return replaceInvalid(bytes.TrimPrefix(b, utf8BOM))
}

func replaceInvalid(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var out strings.Builder
	out.Grow(len(b))
	for len(b) > 0 {
		r, n := utf8.DecodeRune(b)
		if r != utf8.RuneError || n > 1 {
			out.Write(b[:n])
		} else {
			out.WriteRune(utf8.RuneError)
			n = subpart(b)
		}
		b = b[n:]
	}
	return out.String()
}

// subpart is how many bytes at the head of b start a sequence and are therefore one error together.
func subpart(b []byte) int {
	low, high, need := byte(0x80), byte(0xbf), 0
	switch c := b[0]; {
	case c >= 0xc2 && c <= 0xdf:
		need = 1
	case c >= 0xe0 && c <= 0xef:
		need = 2
		if c == 0xe0 {
			low = 0xa0
		}
		if c == 0xed {
			high = 0x9f
		}
	case c >= 0xf0 && c <= 0xf4:
		need = 3
		if c == 0xf0 {
			low = 0x90
		}
		if c == 0xf4 {
			high = 0x8f
		}
	}
	n := 1
	for n <= need && n < len(b) && b[n] >= low && b[n] <= high {
		n, low, high = n+1, 0x80, 0xbf
	}
	return n
}

func decodeUTF16(b []byte, order binary.ByteOrder) string {
	units := make([]uint16, len(b)/2)
	for i := range units {
		units[i] = order.Uint16(b[2*i:])
	}
	out := string(utf16.Decode(units))
	if len(b)%2 == 1 {
		out += string(utf8.RuneError)
	}
	return strings.TrimPrefix(out, "\ufeff")
}

// windows1252 is what stands for the bytes 0x80 to 0x9f; every other byte is its own code point.
var windows1252 = [32]rune{
	0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d,
	0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d,
	0x017e, 0x0178,
}

func decodeWindows1252(b []byte) string {
	var out strings.Builder
	out.Grow(len(b))
	for _, c := range b {
		if c >= 0x80 && c <= 0x9f {
			out.WriteRune(windows1252[c-0x80])
		} else {
			out.WriteRune(rune(c))
		}
	}
	return out.String()
}

// unitsOf is how many UTF-16 units the character that starts with this byte takes, 0 for a byte inside one.
func unitsOf(c byte) int {
	switch {
	case c&0xc0 == 0x80:
		return 0
	case c >= 0xf0:
		return 2
	}
	return 1
}

// units is `s.length`.
func units(s string) int {
	n := 0
	for i := range len(s) {
		n += unitsOf(s[i])
	}
	return n
}

// slice16 is `s.slice(0, n)`; half of a character that is left becomes U+FFFD.
func slice16(s string, n int) string {
	if len(s) <= n {
		return s
	}
	at := 0
	for i := range len(s) {
		w := unitsOf(s[i])
		if at+w > n {
			if at < n {
				return s[:i] + string(utf8.RuneError)
			}
			return s[:i]
		}
		at += w
	}
	return s
}

// appendUnit adds one UTF-16 unit, a half of a pair as the three bytes it would have.
func appendUnit(b []byte, u uint32) []byte {
	if utf16.IsSurrogate(rune(u)) {
		return append(b, byte(0xe0|u>>12), byte(0x80|u>>6&0x3f), byte(0x80|u&0x3f))
	}
	return utf8.AppendRune(b, rune(u))
}

func surrogateAt(s string, i int) (rune, bool) {
	if i+2 >= len(s) || s[i] != 0xed || s[i+1] < 0xa0 || s[i+1] > 0xbf {
		return 0, false
	}
	return 0xd000 | rune(s[i+1]&0x3f)<<6 | rune(s[i+2]&0x3f), true
}

// joinPairs makes valid UTF-8 of text that may hold halves of surrogate pairs.
func joinPairs(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); {
		if first, ok := surrogateAt(s, i); ok {
			r := utf8.RuneError
			if second, ok := surrogateAt(s, i+3); ok {
				r = utf16.DecodeRune(first, second)
			}
			if r == utf8.RuneError {
				i += 3
			} else {
				i += 6
			}
			out = utf8.AppendRune(out, r)
			continue
		}
		out = append(out, s[i])
		i++
	}
	return string(out)
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

func hexValue(s string) uint32 {
	var v uint32
	for i := range len(s) {
		c := s[i] | 0x20
		if c >= 'a' {
			c -= 'a' - '9' - 1
		}
		v = v<<4 | uint32(c-'0')
	}
	return v
}

// codeAt reads an `_xHHHH_` code, with which a workbook writes a character XML cannot hold.
func codeAt(s string, i int) (uint32, bool) {
	if i+7 > len(s) || s[i] != '_' || s[i+1]|0x20 != 'x' || s[i+6] != '_' {
		return 0, false
	}
	for _, c := range []byte(s[i+2 : i+6]) {
		if !isHex(c) {
			return 0, false
		}
	}
	return hexValue(s[i+2 : i+6]), true
}

// decodeCodes replaces every `_xHHHH_` code; write says how a unit is added.
func decodeCodes(s string, write func([]byte, uint32) []byte) string {
	if !strings.Contains(s, "_x") && !strings.Contains(s, "_X") {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); {
		if u, ok := codeAt(s, i); ok {
			out = write(out, u)
			i += 7
			continue
		}
		out = append(out, s[i])
		i++
	}
	return string(out)
}

// plainText is a text cell or shared string as a workbook means it.
func plainText(s string) string {
	s = decodeCodes(joinPairs(s), appendUnit)
	return joinPairs(strings.ReplaceAll(s, "\r\n", "\n"))
}

// formulaText is the cached text of a formula. SheetJS decoded it twice, the first time on the bytes, so a code there
// stands for one byte of UTF-8 and references are resolved once more.
func formulaText(s string) string {
	s = decodeCodes(joinPairs(s), func(b []byte, u uint32) []byte { return append(b, byte(u)) })
	s = unescapeLoose(replaceInvalid([]byte(s)))
	s = decodeCodes(s, appendUnit)
	return joinPairs(strings.ReplaceAll(s, "\r\n", "\n"))
}

// looseReference reads `&(?:quot|apos|gt|lt|amp|#x?([\da-fA-F]+));` without regard to case at the head of s, and gives
// what SheetJS puts in its place.
func looseReference(s string) (unit uint32, length int) {
	if len(s) > 2 && s[1] == '#' {
		at, base := 2, 10.0
		if s[at]|0x20 == 'x' {
			// Only a small x makes the number hexadecimal.
			if s[at] == 'x' {
				base = 16
			}
			at++
		}
		value, reading, from := 0.0, true, at
		for ; at < len(s) && isHex(s[at]); at++ {
			d := float64(hexValue(s[at : at+1]))
			if reading = reading && d < base; reading {
				value = math.Mod(value*base+d, 65536)
			}
		}
		if at == from || at >= len(s) || s[at] != ';' {
			return 0, 0
		}
		return uint32(value), at + 1
	}
	for _, name := range []string{"quot;", "apos;", "gt;", "lt;", "amp;"} {
		if len(s) <= len(name) || !strings.EqualFold(s[1:1+len(name)], name) {
			continue
		}
		// Only the small spelling is the entity; SheetJS answers NUL for another.
		if s[1:1+len(name)] != name {
			return 0, len(name) + 1
		}
		return uint32(map[string]byte{"quot;": '"', "apos;": '\'', "gt;": '>', "lt;": '<', "amp;": '&'}[name]), len(name) + 1
	}
	return 0, 0
}

func unescapeLoose(s string) string {
	if !strings.Contains(s, "&") {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); {
		if s[i] == '&' {
			if u, n := looseReference(s[i:]); n > 0 {
				out = appendUnit(out, u)
				i += n
				continue
			}
		}
		out = append(out, s[i])
		i++
	}
	return string(out)
}

// textCell is a text as a cell keeps it: nothing when it is blank, cut to the longest any field takes.
func textCell(s string) Cell {
	if js.Trim(s) == "" {
		return Cell{}
	}
	return Cell{Kind: Text, Text: slice16(s, cellChars)}
}
