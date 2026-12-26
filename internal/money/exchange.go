package money

import (
	"math/big"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// A rate is a decimal string, household units per unit of the other currency ("0.9432": 1 EUR is 0.9432 CHF). MinRate
// and MaxRate are the smallest and the largest one that can be stored.
const (
	rateFractionDigits = 12
	rateIntegerDigits  = 6
	MinRate            = "0.000000000001"
	MaxRate            = "999999.999999999999"
)

func pow10(n int) *big.Int { return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(n)), nil) }

// halfUp is n / d rounded half up, both positive.
func halfUp(n, d *big.Int) *big.Int {
	twice := new(big.Int).Lsh(n, 1)
	return twice.Quo(twice.Add(twice, d), new(big.Int).Lsh(d, 1))
}

// ConvertMinor is |amount| x rate in the minor units of the target, rounded half up, with the sign of the amount.
// fromExp and toExp are the minor-unit digits of the two currencies. Not ok for what is no rate, and when the result
// is zero or past limit.
func ConvertMinor(amount int64, rate string, fromExp, toExp int, limit int64) (int64, bool) {
	if !contract.IsExchangeRate(rate) {
		return 0, false
	}
	whole, fraction, _ := strings.Cut(rate, ".")
	value, _ := new(big.Int).SetString(whole+fraction, 10)
	n := new(big.Int).Abs(big.NewInt(amount))
	n.Mul(n.Mul(n, value), pow10(toExp))
	converted := halfUp(n, pow10(len(fraction)+fromExp))
	if converted.Sign() == 0 || converted.Cmp(big.NewInt(limit)) > 0 {
		return 0, false
	}
	if amount < 0 {
		return -converted.Int64(), true
	}
	return converted.Int64(), true
}

// ImpliedRate is the rate a converted amount stands for, without trailing zeros. A rate that cannot be stored is pulled
// to MinRate or MaxRate.
func ImpliedRate(amount, converted int64, fromExp, toExp int) string {
	if amount == 0 || converted == 0 {
		return MinRate
	}
	n := new(big.Int).Abs(big.NewInt(converted))
	n.Mul(n, pow10(fromExp+rateFractionDigits))
	d := new(big.Int).Abs(big.NewInt(amount))
	rate := halfUp(n, d.Mul(d, pow10(toExp)))
	if rate.Sign() == 0 {
		return MinRate
	}
	digits := rate.String()
	if pad := rateFractionDigits + 1 - len(digits); pad > 0 {
		digits = strings.Repeat("0", pad) + digits
	}
	whole, fraction := digits[:len(digits)-rateFractionDigits], strings.TrimRight(digits[len(digits)-rateFractionDigits:], "0")
	if len(whole) > rateIntegerDigits {
		return MaxRate
	}
	if fraction == "" {
		return whole
	}
	return whole + "." + fraction
}

// HouseholdAmount is what an amount comes to in the household currency: itself when it is in it, its frozen conversion
// when that is into it, else nil, and the amount counts in no total of the household.
func HouseholdAmount(amount int64, currency string, base *int64, baseCurrency *string, household string) *int64 {
	if currency == household {
		return &amount
	}
	if base != nil && baseCurrency != nil && *baseCurrency == household {
		return base
	}
	return nil
}
