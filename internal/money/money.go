// Package money is the arithmetic of amounts: integer minor units, never floats, and divisions whose parts add up
// exactly. It knows nothing of the database.
package money

import (
	"cmp"
	"errors"
	"math/bits"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// maxSafe is the largest integer a client written in JavaScript reads exactly.
const maxSafe = 1<<53 - 1

var (
	amountRE   = regexp.MustCompile(`^([+-])?(\d+)(?:[.,](\d+))?$`)
	currencyRE = regexp.MustCompile(`^[A-Z]{3}$`)
)

// ParseAmount reads "1'234.50", "1 234,50" or "-12.3" as minor units.
func ParseAmount(input string, decimals int) (int64, error) {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == '\uFEFF' || r == '\'' || r == '’' {
			return -1
		}
		return r
	}, input)
	m := amountRE.FindStringSubmatch(cleaned)
	if m == nil {
		return 0, errors.New("not a valid amount")
	}
	if len(m[3]) > decimals {
		return 0, errors.New("too many decimal places")
	}
	value, err := strconv.ParseInt(m[2]+m[3]+strings.Repeat("0", decimals-len(m[3])), 10, 64)
	if err != nil || value > maxSafe {
		return 0, errors.New("the amount is too large")
	}
	if m[1] == "-" {
		value = -value
	}
	return value, nil
}

// The currencies whose minor unit has not two digits.
var exponents = map[string]int{
	"BIF": 0, "BYR": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "JPY": 0, "KMF": 0, "KRW": 0, "PYG": 0, "RWF": 0, "UGX": 0,
	"UYI": 0, "VND": 0, "VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
	"BHD": 3, "IQD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3,
	"CLF": 4,
}

// CurrencyExponent is the number of minor-unit digits of an ISO 4217 currency (CHF 2, JPY 0, KWD 3).
func CurrencyExponent(currency string) (int, error) {
	code := strings.ToUpper(currency)
	if !currencyRE.MatchString(code) {
		return 0, errors.New("invalid currency code")
	}
	if exp, ok := exponents[code]; ok {
		return exp, nil
	}
	return 2, nil
}

// ToDecimalString is a plain decimal, 194975 as "1949.75", which ParseAmount reads back.
func ToDecimalString(value int64, decimals int) string {
	sign, digits := "", strconv.FormatInt(value, 10)
	if value < 0 {
		sign, digits = "-", digits[1:]
	}
	if pad := decimals + 1 - len(digits); pad > 0 {
		digits = strings.Repeat("0", pad) + digits
	}
	if decimals == 0 {
		return sign + digits
	}
	return sign + digits[:len(digits)-decimals] + "." + digits[len(digits)-decimals:]
}

// The currencies Swiss German writes with a sign of their own; the others are written with their code.
var symbols = map[string]string{
	"ATS": "öS", "AUD": "AU$", "BGM": "BGK", "BGO": "BGJ", "BRL": "R$", "CAD": "CA$", "CNY": "CN¥", "DEM": "DM", "GBP": "£",
	"HKD": "HK$", "ILS": "₪", "INR": "₹", "JPY": "¥", "KRW": "₩", "MXN": "MX$", "NZD": "NZ$", "THB": "฿", "TWD": "NT$",
	"USD": "$", "VND": "₫", "XAF": "FCFA", "XCD": "EC$", "XCG": "Cg.", "XOF": "F\u202fCFA", "XPF": "CFPF",
}

// FormatAmount is an amount as Swiss German writes it: "CHF 1'234.50", "CHF-0.50".
func FormatAmount(value int64, currency string) (string, error) {
	exp, err := CurrencyExponent(currency)
	if err != nil {
		return "", err
	}
	code := strings.ToUpper(currency)
	text := ToDecimalString(value, exp)
	sign, text := "\u00a0", strings.TrimPrefix(text, "-")
	if value < 0 {
		sign = "-"
	}
	whole, fraction, _ := strings.Cut(text, ".")
	for i := len(whole) - 3; i > 0; i -= 3 {
		whole = whole[:i] + "'" + whole[i:]
	}
	if exp > 0 {
		whole += "." + fraction
	}
	return cmp.Or(symbols[code], code) + sign + whole, nil
}

// Allocate divides amount in proportion to the weights by largest remainder: the parts add up to it exactly. It works
// on the magnitude, so a refund splits like the expense it reverses; what is left over goes to the largest remainders,
// the earlier weight first, so callers pass the weights in a stable order. A weight of 0 never receives anything.
// Weights that are negative or all zero are a mistake of the caller and panic.
func Allocate(amount int64, weights []int64) []int64 {
	sum := int64(0)
	for _, w := range weights {
		if w < 0 {
			panic("money: a weight is negative")
		}
		sum += w
	}
	if sum == 0 {
		panic("money: cannot divide an amount between nobody")
	}
	left := uint64(max(amount, -amount))
	parts := make([]int64, len(weights))
	remainders := make([]uint64, len(weights))
	order := make([]int, 0, len(weights))
	magnitude := left
	for i, w := range weights {
		// The product needs 128 bits; the quotient is at most the magnitude, so it fits again.
		hi, lo := bits.Mul64(magnitude, uint64(w))
		quotient, remainder := bits.Div64(hi, lo, uint64(sum))
		parts[i], remainders[i] = int64(quotient), remainder
		left -= quotient
		if w > 0 {
			order = append(order, i)
		}
	}
	slices.SortStableFunc(order, func(a, b int) int { return cmp.Compare(remainders[b], remainders[a]) })
	for _, i := range order[:left] {
		parts[i]++
	}
	if amount < 0 {
		for i := range parts {
			parts[i] = -parts[i]
		}
	}
	return parts
}
