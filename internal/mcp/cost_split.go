package mcp

import (
	"cmp"
	"encoding/json/jsontext"
	"math"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// named is a person the way the API's requests name them: a member by userId, somebody outside the household by
// participantId.
func named(p person) body {
	if p.outside {
		return body{"participantId": p.id}
	}
	return body{"userId": p.id}
}

// paidByOf names the one person who paid it all, as POST and PATCH /costs take it.
func (b body) paidByOf(p person) {
	if p.outside {
		b["paidByParticipantId"] = p.id
	} else {
		b["paidByUserId"] = p.id
	}
}

// narrowTo sets the people an equal split is narrowed to: members and people outside the household are two lists.
func (b body) narrowTo(people []person) {
	var members, outside []string
	for _, p := range people {
		if p.outside {
			outside = append(outside, p.id)
		} else {
			members = append(members, p.id)
		}
	}
	b.set("participantIds", members).set("outsideParticipantIds", outside)
}

// resolvePeople resolves several references among the people of a book.
func (s *session) resolvePeople(refs []string, book *contract.CostBook) ([]person, error) {
	people := make([]person, len(refs))
	for i, ref := range refs {
		p, err := s.resolvePerson(ref, book)
		if err != nil {
			return nil, err
		}
		people[i] = p
	}
	return people, nil
}

// amountsByPerson reads {person: amount} as the API's list of people with an amount in minor units. The amounts are
// decimals in the entry's currency, positive also for a refund, and add up to whole (the amount without its sign); with
// byParts they are parts of it instead, divided by largest remainder so they add up exactly.
func (s *session) amountsByPerson(book *contract.CostBook, field string, given jsontext.Value, whole int64, currency string, byParts bool) ([]body, error) {
	object := objectOf(given)
	if object == nil || len(object.Keys) == 0 {
		return nil, invalid("%s names nobody: give a person and an amount each.", field)
	}
	people, err := s.resolvePeople(object.Keys, book)
	if err != nil {
		return nil, err
	}
	type share struct {
		person person
		text   string
	}
	shares := make([]share, len(people))
	for i, ref := range object.Keys {
		text, err := amountText(object.M[ref], ref, field)
		if err != nil {
			return nil, err
		}
		shares[i] = share{people[i], text}
	}
	slices.SortStableFunc(shares, func(a, b share) int { return cmp.Compare(a.person.id, b.person.id) })
	amounts := make([]int64, len(shares))
	if byParts {
		for i, sh := range shares {
			// A number of parts ('2', '1.5') as the whole number allocate weighs by: thousandths of a part.
			weight, err := parseAmount(sh.text, 3)
			if err != nil || weight <= 0 {
				return nil, invalid("The values of %s are parts when byParts is set: positive numbers such as '2' and '1', not \"%s\".", field, sh.text)
			}
			amounts[i] = weight
		}
		amounts = allocate(whole, amounts)
	} else {
		var sum int64
		for i, sh := range shares {
			amount, err := toMinor(sh.text, currency)
			if err != nil {
				return nil, err
			}
			if amount <= 0 {
				return nil, invalid("The amounts of %s are positive, also for a refund.", field)
			}
			amounts[i] = amount
			sum += amount
		}
		if sum != whole {
			off := "too much"
			if sum < whole {
				off = "missing"
			}
			return nil, invalid("The %s add up to %s, the amount is %s: %s %s.", field, money(sum, currency), money(whole, currency),
				money(int64(math.Abs(float64(whole-sum))), currency), off)
		}
	}
	out := []body{}
	for i, sh := range shares {
		if amounts[i] > 0 {
			b := named(sh.person)
			b["amountMinor"] = amounts[i]
			out = append(out, b)
		}
	}
	return out, nil
}

// amountText is a value of a {person: amount} object: text, or a number the model wrote without quotes.
func amountText(value any, ref, field string) (string, error) {
	switch v := value.(type) {
	case string:
		return v, nil
	case float64:
		if !math.IsInf(v, 0) && !math.IsNaN(v) {
			return schema.Number(v), nil
		}
	}
	return "", invalid("The value for \"%s\" in %s is not an amount: give a decimal such as '42.50'.", ref, field)
}

// conversion reads the conversion of an entry or payment in another currency as the API takes it. A rate that is null
// (clear it, when changing) or absent (leave it) passes through; it is a plain decimal, a comma read as the point.
func (s *session) conversion(exchangeRate schema.Opt[string], convertedAmount *string) (schema.Opt[string], *int64, error) {
	if exchangeRate.V != nil && convertedAmount != nil {
		return exchangeRate, nil, invalid("Give exchangeRate or convertedAmount, not both.")
	}
	var converted *int64
	if convertedAmount != nil {
		minor, err := toMinor(*convertedAmount, s.household.Currency)
		if err != nil {
			return exchangeRate, nil, err
		}
		if minor <= 0 {
			return exchangeRate, nil, invalid("convertedAmount is positive, also for a refund.")
		}
		converted = &minor
	}
	if exchangeRate.V != nil {
		exchangeRate = schema.Some(strings.Replace(strings.TrimSpace(*exchangeRate.V), ",", ".", 1))
	}
	return exchangeRate, converted, nil
}

// counts says whether an amount with its frozen conversion counts in the household's balances and totals.
func counts(home, currency string, converted *int64, convertedCurrency *string) bool {
	return currency == home || converted != nil && convertedCurrency != nil && *convertedCurrency == home
}

// noRate is what a missing exchange rate means, for the summary of a tool that booked or listed such an amount.
const noRate = "It is in another currency without an exchange rate, so it counts in no balance or total until one is set (exchangeRate or convertedAmount; whoami shows the last rates)."

// convertedText is what an amount in another currency came to, when it was converted: ` (= 94.32 CHF at 0.9432)`.
func convertedText(home string, converted *int64, convertedCurrency, exchangeRate *string) string {
	if converted == nil {
		return ""
	}
	rate := "null"
	if exchangeRate != nil {
		rate = *exchangeRate
	}
	return " (= " + money(*converted, or(convertedCurrency, home)) + " at " + rate + ")"
}

// firstOf is the first of the names and ids a person may be known by.
func firstOf(values ...*string) any {
	for _, v := range values {
		if v != nil {
			return *v
		}
	}
	return nil
}

// partyRow is one person of a balance view: what they paid and bear, the payments they made and received, and where
// they stand.
func partyRow(p contract.PartyBalance, m func(int64) string) row {
	var made, received any
	if p.SentMinor != 0 {
		made = m(p.SentMinor)
	}
	if p.ReceivedMinor != 0 {
		received = m(p.ReceivedMinor)
	}
	return row{
		{"person", firstOf(p.Name, p.UserID, p.ParticipantID)},
		{"outside", flag(p.Outside)},
		{"paid", m(p.PaidMinor)},
		{"share", m(p.ShareMinor)},
		{"paymentsMade", made},
		{"paymentsReceived", received},
		{"balance", m(p.BalanceMinor)},
	}
}

// transfer is a payment that would square the balances: who pays whom how much.
type transfer struct {
	from, to  any
	amount    int64
	canRecord *bool
}

func groupTransfer(t contract.SuggestedTransfer) transfer {
	return transfer{firstOf(t.FromName, t.FromUserID, t.FromParticipantID), firstOf(t.ToName, t.ToUserID, t.ToParticipantID), t.AmountMinor, t.CanRecord}
}

func (t transfer) row(m func(int64) string) row {
	r := row{{"from", t.from}, {"to", t.to}, {"amount", m(t.amount)}}
	if t.canRecord != nil && !*t.canRecord {
		r = append(r, entry{"canRecord", false})
	}
	return r
}
