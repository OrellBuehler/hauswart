package core

import (
	"fmt"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// conversion is what an amount of another currency came to in the household currency when it was booked, signed like
// the amount, with the rate as it was entered or as the converted amount implies it. Frozen: a later rate never
// rewrites it.
type conversion struct {
	rate         string
	baseAmount   int64
	baseCurrency string
}

func conversionOf(rate *string, base *int64, currency *string) *conversion {
	if rate == nil || base == nil || currency == nil {
		return nil
	}
	return &conversion{*rate, *base, *currency}
}

// put sets the columns of a conversion, NULL without one.
func (v *conversion) put(set db.Set) {
	set["exchange_rate"], set["base_amount_minor"], set["base_currency"] = nil, nil, nil
	if v != nil {
		set["exchange_rate"], set["base_amount_minor"], set["base_currency"] = v.rate, v.baseAmount, v.baseCurrency
	}
}

// conversionRequest is the two fields a request may name a conversion with, at most one of them; null clears.
type conversionRequest struct {
	rate      schema.Opt[string]
	converted schema.Opt[int64]
}

func exponents(from, to string) (int, int, error) {
	a, err := money.CurrencyExponent(from)
	if err != nil {
		return 0, 0, err
	}
	b, err := money.CurrencyExponent(to)
	return a, b, err
}

// computeConversion is nil when the numbers give no conversion: the converted amount rounds to zero or is past the
// largest an entry may be.
func computeConversion(q conversionRequest, amount int64, currency, household string) (*conversion, error) {
	from, to, err := exponents(currency, household)
	if err != nil {
		return nil, err
	}
	if q.rate.V != nil {
		base, ok := money.ConvertMinor(amount, *q.rate.V, from, to, contract.MaxCostMinor)
		if !ok {
			return nil, nil
		}
		return &conversion{*q.rate.V, base, household}, nil
	}
	converted := or(q.converted.V, 0)
	if converted < 1 || converted > contract.MaxCostMinor {
		return nil, nil
	}
	rate := money.ImpliedRate(amount, converted, from, to)
	if amount < 0 {
		converted = -converted
	}
	return &conversion{rate, converted, household}, nil
}

// resolveConversion is the conversion a request asks for; given is false when it names none, and the conversion is nil
// when it clears the one there is.
func resolveConversion(q conversionRequest, amount int64, currency, household string) (v *conversion, given bool, err error) {
	rate, converted := q.rate, q.converted
	switch {
	case rate.Set && converted.Set:
		return nil, false, app.InvalidField("convertedAmountMinor", "Give either exchangeRate or convertedAmountMinor, not both")
	case rate.Set && rate.V == nil, converted.Set && converted.V == nil:
		return nil, true, nil
	case !rate.Set && !converted.Set:
		return nil, false, nil
	}
	field := "exchangeRate"
	if !rate.Set {
		field = "convertedAmountMinor"
	}
	if currency == household {
		return nil, false, app.InvalidField(field, "The amount is in the household currency and needs no conversion")
	}
	v, err = computeConversion(q, amount, currency, household)
	if err == nil && v == nil {
		err = app.InvalidField(field, "The converted amount is zero or too large for this amount")
	}
	return v, true, err
}

// carryConversion is what happens to the stored conversion of an amount that changes when the request names none. It
// stays while amount and currency stay, converts another amount again at its own rate and goes with a change of the
// currency (or of the household's). what is "entry" or "payment".
func carryConversion(current *conversion, amount int64, currency string, nextAmount int64, nextCurrency, household, what string) (v *conversion, changed bool, err error) {
	switch {
	case current == nil || nextCurrency == currency && nextAmount == amount:
		return nil, false, nil
	case nextCurrency != currency || current.baseCurrency != household:
		return nil, true, nil
	}
	v, err = computeConversion(conversionRequest{rate: some(current.rate)}, nextAmount, nextCurrency, household)
	if err == nil && v == nil {
		err = app.InvalidField("amountMinor", fmt.Sprintf(
			"At the %s's exchange rate this amount converts to zero or too much: send exchangeRate or convertedAmountMinor", what))
	}
	return v, true, err
}

// ExchangeRates is, for every other currency an entry or a payment was converted from, the rate used most recently: by
// its date, then when it was entered, then its id. It is what the household entered itself; there is no rate source.
func ExchangeRates(c *app.Ctx) (contract.ExchangeRates, error) {
	h, err := GetHousehold(c)
	if err != nil {
		return contract.ExchangeRates{}, err
	}
	items, err := db.Query[contract.ExchangeRatesItem](c.DB, `SELECT currency, exchange_rate, date FROM (
		SELECT currency, exchange_rate, date, row_number() OVER (PARTITION BY currency ORDER BY date DESC, created_at DESC, id DESC) AS n FROM (
			SELECT id, currency, exchange_rate, base_currency, date, created_at FROM cost_entries
			UNION ALL SELECT id, currency, exchange_rate, base_currency, date, created_at FROM settlements)
		WHERE exchange_rate IS NOT NULL AND currency <> ?1 AND base_currency = ?1
	) WHERE n = 1 ORDER BY currency`, h.Currency)
	return contract.ExchangeRates{BaseCurrency: h.Currency, Items: items}, err
}
