package money

import (
	"fmt"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// guard turns the panic of a refused input into the error the TypeScript threw.
func guard[T any](f func() T) (out T, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	return f(), nil
}

func decimals(d *int) int {
	if d == nil {
		return 2
	}
	return *d
}

func TestMoneyCalls(t *testing.T) {
	golden.Replay(t, "testdata/money.json.gz", map[string]any{
		"allocate": func(amount int64, weights []int64) ([]int64, error) {
			return guard(func() []int64 { return Allocate(amount, weights) })
		},
		"compareIds":       strings.Compare,
		"currencyExponent": CurrencyExponent,
		"parseAmount": func(input string, d *int) (int64, error) {
			return ParseAmount(input, decimals(d))
		},
		"toDecimalString": func(value int64, d *int) string { return ToDecimalString(value, decimals(d)) },
		// minor is int64 here; the helpers of the web forms stay in the web app.
	}, "minor", "formatShare", "formatAmount", "parseShareBasis", "parseSharePercent", "shareOf", "shareToInput")
}

func TestFormatAmount(t *testing.T) {
	for _, c := range []struct {
		amount   int64
		currency string
		want     string
	}{
		{123450, "CHF", "CHF\u00a01'234.50"},
		{-50, "CHF", "CHF-0.50"},
		{123450, "eur", "EUR\u00a01'234.50"},
		{1235, "JPY", "¥\u00a01'235"},
		{-123456789, "USD", "$-1'234'567.89"},
		{1234567, "KWD", "KWD\u00a01'234.567"},
		{5, "GBP", "£\u00a00.05"},
	} {
		if got, err := FormatAmount(c.amount, c.currency); err != nil || got != c.want {
			t.Errorf("FormatAmount(%d, %s) = %q, %v; want %q", c.amount, c.currency, got, err, c.want)
		}
	}
	if _, err := FormatAmount(1, "FRANC"); err == nil {
		t.Error("a malformed code was formatted")
	}
}

func TestExchangeCalls(t *testing.T) {
	exponent := func(code string) int {
		exp, err := CurrencyExponent(code)
		if err != nil {
			t.Fatal(err)
		}
		return exp
	}
	optional := func(v int64, ok bool) *int64 {
		if !ok {
			return nil
		}
		return &v
	}
	golden.Replay(t, "testdata/exchange.json.gz", map[string]any{
		"isExchangeRate": contract.IsExchangeRate,
		"convertMinor": func(amount int64, rate string, from, to int, limit int64) *int64 {
			return optional(ConvertMinor(amount, rate, from, to, limit))
		},
		"convertBetween": func(amount int64, rate, from, to string, limit int64) *int64 {
			return optional(ConvertMinor(amount, rate, exponent(from), exponent(to), limit))
		},
		"impliedRate": ImpliedRate,
		"impliedRateBetween": func(amount, converted int64, from, to string) string {
			return ImpliedRate(amount, converted, exponent(from), exponent(to))
		},
		"householdAmount": func(row struct {
			AmountMinor     int64   `json:"amountMinor"`
			Currency        string  `json:"currency"`
			BaseAmountMinor *int64  `json:"baseAmountMinor"`
			BaseCurrency    *string `json:"baseCurrency"`
		}, household string) *int64 {
			return HouseholdAmount(row.AmountMinor, row.Currency, row.BaseAmountMinor, row.BaseCurrency, household)
		},
	})
}

func TestSplitCalls(t *testing.T) {
	golden.Replay(t, "testdata/split.json.gz", map[string]any{
		"sharesFor":  SharesFor,
		"amountsFor": AmountsFor,
		"customSplitBy": func(entry Entry, shares []Share) *string {
			return CustomSplitBy(entry.SplitMode, entry.AmountMinor, shares)
		},
		"sharesFromAmounts": SharesFromAmounts,
		// The roster and the grouping of rows are part of the domain, which the route tests cover.
	}, "everybodyOf", "sharesByEntry")
}

type mapOf struct {
	Entries [][2]any `json:"$map"`
}

func (m mapOf) numbers() map[string]int64 {
	out := map[string]int64{}
	for _, e := range m.Entries {
		out[e[0].(string)] = int64(e[1].(float64))
	}
	return out
}

func TestLedgerCalls(t *testing.T) {
	golden.Replay(t, "testdata/ledger.json.gz", map[string]any{
		"convertParts":   ConvertParts,
		"householdSpend": HouseholdSpend,
		"personBalances": func(l struct {
			Paid     mapOf `json:"paid"`
			Share    mapOf `json:"share"`
			Sent     mapOf `json:"sent"`
			Received mapOf `json:"received"`
		}, people []Named) []Balance {
			return (&Ledger{Paid: l.Paid.numbers(), Share: l.Share.numbers(), Sent: l.Sent.numbers(), Received: l.Received.numbers()}).Balances(people)
		},
		"settle": Settle,
		"payersOf": func(entry Entry, rows []PersonAmount) []PersonAmount {
			return PayersOf(entry.AmountMinor, entry.PaidByUserID, rows)
		},
		"mainMember":   MainMember,
		"hasPayerRows": func(payers []PersonAmount) bool { _, rows := StoredPayers(payers); return len(rows) > 0 },
		"storedPayers": func(payers []PersonAmount) any {
			paidBy, rows := StoredPayers(payers)
			return struct {
				PaidByUserID *string        `json:"paidByUserId"`
				Rows         []PersonAmount `json:"rows"`
			}{paidBy, rows}
		},
		"scalePayers": ScalePayers,
	})
}

func TestRuleCalls(t *testing.T) {
	golden.Replay(t, "testdata/rules.json.gz", map[string]any{
		"budgetRange": func(period string, year, month int) any {
			from, to := BudgetRange(period, year, month)
			return map[string]string{"from": from, "to": to}
		},
		"budgetUsage": func(spent, amount int64, warning *int64) any {
			percent := int64(contract.BudgetWarningPercent)
			if warning != nil {
				percent = *warning
			}
			remaining, used, state := BudgetUsage(spent, amount, percent)
			return map[string]any{"remainingMinor": remaining, "percentUsed": used, "state": state}
		},
		"mayRecordPayment": func(caller struct {
			ID   string `json:"id"`
			Role string `json:"role"`
		}, receiver struct {
			ID      string `json:"id"`
			Outside bool   `json:"outside"`
		}) bool {
			return MayRecordPayment(caller.ID, caller.Role, receiver.ID, receiver.Outside)
		},
		"firstOccurrence":         Rule.First,
		"nextOccurrenceAfter":     Rule.NextAfter,
		"nextOccurrenceOnOrAfter": Rule.NextOnOrAfter,
		// Only the web forms preview a series.
	}, "dueOccurrences", "occurrencesBetween")
}
