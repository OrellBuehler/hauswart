package mcp

import (
	"cmp"
	"fmt"
	"math"
	"math/big"
	"math/bits"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/orellbuehler/hauswart/internal/schema"
)

const maxSafeInteger = 1<<53 - 1

// currencyExponent is the number of decimals Intl gives an ISO 4217 code.
func currencyExponent(currency string) int {
	switch strings.ToUpper(currency) {
	case "BIF", "BYR", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF":
		return 0
	case "BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND":
		return 3
	case "CLF":
		return 4
	}
	return 2
}

func decimalString(minor int64, decimals int) string {
	sign := ""
	if minor < 0 {
		sign, minor = "-", -minor
	}
	digits := fmt.Sprintf("%0*d", decimals+1, minor)
	whole := len(digits) - decimals
	if decimals == 0 {
		return sign + digits
	}
	return sign + digits[:whole] + "." + digits[whole:]
}

// money is `12.50 CHF`, `-3 JPY`: the amount as a plain decimal in the currency's own precision.
func money(minor int64, currency string) string {
	return decimalString(minor, currencyExponent(currency)) + " " + currency
}

// rate is a price per unit, given in minor units that need not be whole (184.7 Rappen per litre): `1.847 CHF/l`, one
// digit more than the currency's own precision, halves away from zero as toFixed has them.
func rate(perUnit float64, currency, per string) string {
	exponent := currencyExponent(currency)
	value := new(big.Rat).SetFloat64(perUnit / math.Pow10(exponent))
	return value.FloatString(exponent+1) + " " + currency + "/" + per
}

var amountPattern = regexp.MustCompile(`^([+-])?(\d+)(?:[.,](\d+))?$`)

// parseAmount reads a decimal such as "1'234.50", "1 234,50" or "-12.3" into units of 10^-decimals.
func parseAmount(input string, decimals int) (int64, error) {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == '\ufeff' || r == '\'' || r == '’' {
			return -1
		}
		return r
	}, input)
	match := amountPattern.FindStringSubmatch(cleaned)
	if match == nil {
		return 0, fmt.Errorf("Not a valid amount: \"%s\"", input)
	}
	if len(match[3]) > decimals {
		return 0, fmt.Errorf("Too many decimal places in \"%s\"", input)
	}
	whole, _ := strconv.ParseFloat(match[2], 64)
	fraction, _ := strconv.ParseFloat(cmp.Or(match[3]+strings.Repeat("0", decimals-len(match[3])), "0"), 64)
	value := whole*math.Pow10(decimals) + fraction
	if match[1] == "-" {
		value = -value
	}
	if math.Abs(value) > maxSafeInteger {
		return 0, fmt.Errorf("Amount must be an integer in minor units, got %s", schema.Number(value))
	}
	return int64(value), nil
}

var currencyCode = regexp.MustCompile(`^[A-Za-z]{3}$`)

// toMinor is a decimal amount such as '123.45' in minor units of the currency; a typo is an invalid_request.
// price sets an amount in the household's currency under the names the API has for it (`xMinor`, `xCurrency`); null clears it.
func (s *session) price(b body, name string, amount schema.Opt[string]) error {
	switch {
	case !amount.Set:
		return nil
	case amount.V == nil:
		b[name+"Minor"] = nil
		return nil
	}
	minor, err := toMinor(*amount.V, s.household.Currency)
	b[name+"Minor"], b[name+"Currency"] = minor, s.household.Currency
	return err
}

// priceText is such an amount in an answer, nil when there is none.
func priceText(minor schema.Opt[int64], currency schema.Opt[string]) any {
	if minor.V == nil || currency.V == nil {
		return nil
	}
	return money(*minor.V, *currency.V)
}

func toMinor(amount, currency string) (int64, error) {
	if !currencyCode.MatchString(currency) {
		return 0, invalid("currency is not a well-formed currency code")
	}
	minor, err := parseAmount(amount, currencyExponent(currency))
	if err != nil {
		return 0, invalid("%s", err)
	}
	return minor, nil
}

// allocate divides amount in proportion to weights so that the parts add up to it exactly: largest remainder, ties to
// the earlier weight.
func allocate(amount int64, weights []int64) []int64 {
	var sum uint64
	for _, w := range weights {
		sum += uint64(w)
	}
	abs := uint64(max(amount, -amount))
	out, rest, order := make([]int64, len(weights)), make([]uint64, len(weights)), make([]int, len(weights))
	left := abs
	for i, w := range weights {
		hi, lo := bits.Mul64(abs, uint64(w))
		base, rem := bits.Div64(hi, lo, sum)
		out[i], rest[i], order[i] = int64(base), rem, i
		left -= base
	}
	slices.SortStableFunc(order, func(a, b int) int { return cmp.Compare(rest[b], rest[a]) })
	for _, i := range order[:left] {
		out[i]++
	}
	if amount < 0 {
		for i := range out {
			out[i] = -out[i]
		}
	}
	return out
}
