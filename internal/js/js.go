// Package js does what a few functions of JavaScript do, where an answer or a stored value depends on it.
package js

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// String is a number as `String(n)` writes it: 1, 1.5, 1e+21.
func String(f float64) string {
	switch {
	case math.IsNaN(f):
		return "NaN"
	case math.IsInf(f, 1):
		return "Infinity"
	case math.IsInf(f, -1):
		return "-Infinity"
	case f == 0:
		return "0"
	}
	if abs := math.Abs(f); abs >= 1e21 || abs < 1e-6 {
		s := strconv.FormatFloat(f, 'e', -1, 64)
		mantissa, exp, _ := strings.Cut(s, "e")
		return mantissa + "e" + exp[:1] + strings.TrimLeft(exp[1:], "0")
	}
	return strconv.FormatFloat(f, 'f', -1, 64)
}

var decimal = regexp.MustCompile(`^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$`)

// Number is `Number(s)`; ok is false for NaN.
func Number(s string) (f float64, ok bool) {
	s = Trim(s)
	switch s {
	case "":
		return 0, true
	case "Infinity", "+Infinity":
		return math.Inf(1), true
	case "-Infinity":
		return math.Inf(-1), true
	}
	if len(s) > 2 && s[0] == '0' {
		if base := map[byte]int{'x': 16, 'X': 16, 'o': 8, 'O': 8, 'b': 2, 'B': 2}[s[1]]; base != 0 {
			n, err := strconv.ParseUint(s[2:], base, 64)
			return float64(n), err == nil && !strings.Contains(s, "_")
		}
	}
	if !decimal.MatchString(s) {
		return 0, false
	}
	f, _ = strconv.ParseFloat(s, 64)
	return f, true
}

func isSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// NameKey is what two names of cost books, tags and people are compared by, as
// `name.trim().normalize("NFC").toLocaleLowerCase("de")`.
func NameKey(name string) string {
	// JavaScript keeps the dot of a capital İ; Go would drop it.
	return strings.ToLower(strings.ReplaceAll(norm.NFC.String(Trim(name)), "İ", "i̇"))
}

// Trim is `s.trim()`.
func Trim(s string) string { return strings.TrimFunc(s, isSpace) }

// Round is `Math.round`: halves go up.
func Round(f float64) float64 { return math.Floor(f + 0.5) }

// Fixed is `Number(f.toFixed(digits))`.
func Fixed(f float64, digits int) float64 {
	out, _ := strconv.ParseFloat(strconv.FormatFloat(f, 'f', digits, 64), 64)
	return out
}

// Len is the length of a string in UTF-16 units, as limits on text count it.
func Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// Cut is `s.slice(0, n)`, without leaving half of a character behind.
func Cut(s string, n int) string {
	at := 0
	for i, r := range s {
		if at += utf16.RuneLen(r); at > n {
			return s[:i]
		}
	}
	return s
}

// Valid is s with invalid UTF-8 replaced.
func Valid(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	return strings.ToValidUTF8(s, "\uFFFD")
}
