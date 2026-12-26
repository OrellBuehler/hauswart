package mcp

import (
	"encoding/json/jsontext"
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func bookRow(b contract.CostBook) row {
	var people []party
	var names, closed []*string
	if b.Group != nil && *b.Group {
		for _, p := range b.Participants {
			people = append(people, party{name: p.Name, outside: p.Outside})
			names = append(names, p.Name)
			if p.Archived {
				closed = append(closed, p.Name)
			}
		}
	}
	orNil := func(list []*string) any {
		if len(list) == 0 {
			return nil
		}
		return list
	}
	return row{
		{"id", b.ID},
		{"name", b.Name},
		{"defaultSplit", b.DefaultSplitMode},
		{"taxRelevant", flag(b.TaxRelevant)},
		{"isDefault", flag(b.IsDefault)},
		{"archived", flag(b.ArchivedAt != nil)},
		{"group", flag(len(people) > 0)},
		{"people", orNil(names)},
		{"outside", outsideNames(people)},
		{"archivedPeople", orNil(closed)},
		{"entries", b.EntryCount},
		{"payments", b.SettlementCount},
	}
}

var listCostBooks = &tool{
	name:        "list_cost_books",
	title:       "List cost books",
	description: "The books cost entries are booked into (for example the apartment, everyday household spending, the car, a trip). Each has a default split for entries that name none, a flag for whether the tax class (deductible) applies to its entries, and the number of entries and recorded payments. The default book is where create_cost books without a book. A group book lists its people, outside the household or not (outside, archivedPeople). Archived books are left out unless includeArchived is true.",
	mode:        reading,
	input:       fields{{"includeArchived", boolean().def(false)}},
	run: handle(func(s *session, in struct {
		IncludeArchived bool `json:"includeArchived"`
	}) (result, error) {
		page, err := get(s, contract.OpCostBooksList, query{"includeArchived": in.IncludeArchived, "limit": 200})
		if err != nil {
			return result{}, err
		}
		summary := plural(len(page.Items), "cost book")
		if i := slices.IndexFunc(page.Items, func(b contract.CostBook) bool { return b.IsDefault }); i >= 0 {
			summary += " (default: " + page.Items[i].Name + ")"
		}
		return result{summary: summary + ".", data: row{{"books", rows(page.Items, bookRow)}}}, nil
	}),
}

// view is the people of a balance and the payments that would square them: a group book's own, else the household's
// members.
type view struct {
	group     bool
	transfers []transfer
}

func viewOf(b contract.CostBalances) view {
	v := view{group: b.Group != nil && *b.Group && b.Parties != nil && b.SuggestedTransfers != nil}
	if v.group {
		for _, t := range b.SuggestedTransfers {
			v.transfers = append(v.transfers, groupTransfer(t))
		}
		return v
	}
	for _, t := range b.SuggestedPayments {
		v.transfers = append(v.transfers, transfer{firstOf(t.FromName, &t.FromUserID), firstOf(t.ToName, &t.ToUserID), t.AmountMinor, t.CanRecord})
	}
	return v
}

func (v view) rows(currency string) []row {
	return rows(v.transfers, func(t transfer) row {
		return t.row(func(minor int64) string { return money(minor, currency) })
	})
}

func owes(b contract.CostBalances) string {
	v := viewOf(b)
	if len(v.transfers) == 0 {
		return "everybody is square"
	}
	return strings.Join(rows(v.transfers, func(t transfer) string {
		return t.from.(string) + " owes " + t.to.(string) + " " + money(t.amount, b.Currency)
	}), ", ")
}

func balancesData(b contract.CostBalances) row {
	m := func(minor int64) string { return money(minor, b.Currency) }
	v := viewOf(b)
	scope := "all books"
	if b.Book != nil {
		scope = b.Book.Name
	}
	var people []row
	if v.group {
		people = rows(b.Parties, func(p contract.PartyBalance) row { return partyRow(p, m) })
	} else {
		people = rows(b.People, func(p contract.CostBalancesPeople) row {
			return partyRow(contract.PartyBalance{Name: p.UserName, UserID: &p.UserID, PaidMinor: p.PaidMinor, ShareMinor: p.ShareMinor,
				SentMinor: p.SentMinor, ReceivedMinor: p.ReceivedMinor, BalanceMinor: p.BalanceMinor}, m)
		})
	}
	var leftOut any
	if c := b.CrossBookSettlements; c != nil && c.Count != 0 {
		leftOut = row{{"count", c.Count}, {"total", m(c.TotalMinor)}}
	}
	return row{
		{"scope", scope},
		{"currency", b.Currency},
		{"group", flag(v.group)},
		{"people", people},
		{"suggestedPayments", v.rows(b.Currency)},
		{"otherCurrencyEntries", count(b.OtherCurrencyCount)},
		{"splitEntriesWithoutPayer", count(b.UnassignedPayerCount)},
		{"paymentsAcrossAllBooksLeftOut", leftOut},
	}
}

var getBalances = &tool{
	name:        "get_balances",
	title:       "Who owes whom",
	description: "The running balance of every household member over all time: what each person paid, their share of what was split, the payments they made and received (record_settlement), and the balance (positive = the others owe this person), plus the fewest payments that would square everybody. Covers every book together (group books have balances of their own and are left out), or one book with book (name or id; payments recorded across all books are then left out, paymentsAcrossAllBooksLeftOut says how many). A group book's people include those outside the household. Only the household currency counts: an amount in another currency by its exchange rate, otherCurrencyEntries counts those without one. The per-year settlement in cost_summary is separate and does not include recorded payments.",
	mode:        reading,
	input:       fields{{"book", text()}},
	run: handle(func(s *session, in struct {
		Book string `json:"book"`
	}) (result, error) {
		q := query{"all": true}
		if in.Book != "" {
			book, err := s.resolveBook(in.Book)
			if err != nil {
				return result{}, err
			}
			q = query{"bookId": book.ID}
		}
		balances, err := get(s, contract.OpCostsBalances, q)
		if err != nil {
			return result{}, err
		}
		var groups []string
		if in.Book == "" {
			books, err := get(s, contract.OpCostBooksList, query{"includeArchived": true, "limit": 200})
			if err != nil {
				return result{}, err
			}
			for _, b := range books.Items {
				if b.Group != nil && *b.Group {
					groups = append(groups, b.Name)
				}
			}
		}
		scope := "All books"
		if balances.Book != nil {
			scope = balances.Book.Name
		}
		var note any
		if len(groups) > 0 {
			note = "Group books have balances of their own and are not included here: " + strings.Join(groups, ", ") + " (ask with book)."
		}
		return result{summary: scope + ": " + owes(balances) + ".", data: balancesData(balances).with(entry{"note", note})}, nil
	}),
}

func noSettlementRate(home string, s contract.Settlement) string {
	if counts(home, s.Currency, s.ConvertedAmountMinor.V, s.ConvertedCurrency.V) {
		return ""
	}
	return " It is in another currency without an exchange rate, so it moves no balance until one is set (exchangeRate or convertedAmount; whoami shows the last rates)."
}

// paidLine is who paid whom how much, for the summary of a payment.
func paidLine(s contract.Settlement, home string) string {
	return or(s.FromName, s.FromUserID) + " paid " + or(s.ToName, s.ToUserID) + " " + money(s.AmountMinor, s.Currency) +
		convertedText(home, s.ConvertedAmountMinor.V, s.ConvertedCurrency.V, s.ExchangeRate.V)
}

func settlementRow(s contract.Settlement, home string) row {
	var converted any
	if minor := s.ConvertedAmountMinor.V; minor != nil {
		converted = money(*minor, or(s.ConvertedCurrency.V, home))
	}
	r := row{
		{"id", s.ID},
		{"date", s.Date},
		{"from", or(s.FromName, s.FromUserID)},
		{"to", or(s.ToName, s.ToUserID)},
		{"amount", money(s.AmountMinor, s.Currency)},
		{"exchangeRate", s.ExchangeRate.V},
		{"converted", converted},
		{"noRate", flag(!counts(home, s.Currency, s.ConvertedAmountMinor.V, s.ConvertedCurrency.V))},
		{"outside", outsideNames([]party{
			{name: s.FromName, outside: s.FromOutside != nil && *s.FromOutside},
			{name: s.ToName, outside: s.ToOutside != nil && *s.ToOutside},
		})},
		{"book", s.BookName},
		{"note", s.Note},
	}
	if s.CanEdit != nil && !*s.CanEdit {
		r = append(r, entry{"canEdit", false})
	}
	return r
}

// side names one side of a payment the way the API takes it.
func (b body) side(side string, p person) {
	if p.outside {
		b[side+"ParticipantId"] = p.id
	} else {
		b[side+"UserId"] = p.id
	}
}

var recordSettlement = &tool{
	name:        "record_settlement",
	title:       "Record a payment between two people",
	description: "Records that one person paid another to square what they owe each other (\"Ben paid Anna 45.00\"). It is not a cost: it counts in no expense total and only moves the balances. from defaults to the token's user, to is required (names, ids or 'me'; somebody outside the household needs book, a group book with them in it). amount is a positive decimal such as '45.00' in the household currency unless currency is given, then add exchangeRate or convertedAmount as in create_cost, else it moves no balance. book (name or id, archived books allowed) ties the payment to one book, without it the payment settles across all books. date defaults to today. Only the person who receives the payment can record it, any member when the receiver is somebody outside the household, or an administrator; otherwise (403) tell the user that the receiver has to record it. Look at get_balances first to see what is open (canRecord: false: not by the token's user); this answers with what is still open afterwards.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"to", str()},
		{"from", text()},
		{"amount", str().trim().desc("Positive decimal amount, e.g. '45.00'")},
		{"book", text()},
		{"date", date().opt()},
		{"currency", str().pattern(`^[A-Z]{3}$`, "Invalid string: must match pattern /^[A-Z]{3}$/").opt()},
		{"exchangeRate", text()},
		{"convertedAmount", text()},
		{"note", text()},
	},
	run: handle(func(s *session, in struct {
		To              string  `json:"to"`
		From            *string `json:"from"`
		Amount          string  `json:"amount"`
		Book            string  `json:"book"`
		Date            *string `json:"date"`
		Currency        *string `json:"currency"`
		ExchangeRate    *string `json:"exchangeRate"`
		ConvertedAmount *string `json:"convertedAmount"`
		Note            *string `json:"note"`
	}) (result, error) {
		home := s.household.Currency
		unit := or(in.Currency, home)
		amount, err := toMinor(in.Amount, unit)
		if err != nil {
			return result{}, err
		}
		if amount <= 0 {
			return result{}, invalid("The amount must be positive")
		}
		exchangeRate, converted, err := s.conversion(schema.Maybe(in.ExchangeRate), in.ConvertedAmount)
		if err != nil {
			return result{}, err
		}
		if unit == home && (in.ExchangeRate != nil || in.ConvertedAmount != nil) {
			return result{}, invalid("exchangeRate and convertedAmount are for a payment in another currency than %s: pass currency.", home)
		}
		b := body{"amountMinor": amount, "bookId": nil, "idempotencyKey": s.newKey()}
		open := query{"all": true}
		var book *contract.CostBook
		if in.Book != "" {
			found, err := s.resolveBook(in.Book)
			if err != nil {
				return result{}, err
			}
			book, b["bookId"], open = &found, found.ID, query{"bookId": found.ID}
		}
		receiver, err := s.resolvePerson(in.To, book)
		if err != nil {
			return result{}, err
		}
		payer, err := s.resolvePerson(or(in.From, "me"), book)
		if err != nil {
			return result{}, err
		}
		b.side("from", payer)
		b.side("to", receiver)
		b.set("currency", in.Currency).set("exchangeRate", exchangeRate.V).set("convertedAmountMinor", converted).
			set("date", in.Date).set("note", in.Note)
		settlement, err := send(s, contract.OpSettlementsCreate, b)
		if err != nil {
			return result{}, err
		}
		after, err := get(s, contract.OpCostsBalances, open)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Recorded: " + paidLine(settlement, home) + ". Now " + owes(after) + "." + noSettlementRate(home, settlement),
			data:    settlementRow(settlement, home).with(entry{"stillOpen", viewOf(after).rows(after.Currency)}),
		}, nil
	}),
}

var listSettlements = &tool{
	name:        "list_settlements",
	title:       "List recorded payments",
	description: "The payments recorded between people (record_settlement), newest first. Filter by book (name or id; payments across all books are then left out), year and person (me, a name or id: made or received).",
	mode:        reading,
	input:       append(fields{{"book", text()}, {"year", integer().opt()}, {"person", text()}}, paging()...),
	run: handle(func(s *session, in struct {
		Book   string  `json:"book"`
		Year   *int64  `json:"year"`
		Person string  `json:"person"`
		Limit  *int64  `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		q := query{"year": in.Year, "limit": in.Limit, "cursor": in.Cursor, "includeOutside": true}
		var book *contract.CostBook
		if in.Book != "" {
			found, err := s.resolveBook(in.Book)
			if err != nil {
				return result{}, err
			}
			book, q["bookId"] = &found, found.ID
		}
		if in.Person != "" {
			p, err := s.resolvePerson(in.Person, book)
			if err != nil {
				return result{}, err
			}
			q["userId"] = p.id
		}
		page, err := get(s, contract.OpSettlementsList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "payment") + "." + moreHint(page.NextCursor),
			data: row{
				{"payments", rows(page.Items, func(p contract.Settlement) row { return settlementRow(p, s.household.Currency) })},
				{"nextCursor", page.NextCursor},
			},
		}, nil
	}),
}

var updateSettlement = &tool{
	name:        "update_settlement",
	title:       "Correct a recorded payment",
	description: "Corrects a recorded payment (id from list_settlements); only the fields passed change. Fields as in record_settlement; book: null makes it settle across all books, note and exchangeRate: null clear them. The same rule as record_settlement: only the person who receives the payment, before and after the change; list_settlements marks a payment the token's user may not change with canEdit: false.",
	mode:        updating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"id", str()},
		{"from", text()},
		{"to", text()},
		{"amount", text()},
		{"currency", text()},
		{"exchangeRate", clearable()},
		{"convertedAmount", text()},
		{"date", date().opt()},
		{"book", clearable()},
		{"note", clearable()},
	},
	run: handle(func(s *session, in struct {
		ID              string             `json:"id"`
		From            string             `json:"from"`
		To              string             `json:"to"`
		Amount          *string            `json:"amount"`
		Currency        *string            `json:"currency"`
		ExchangeRate    schema.Opt[string] `json:"exchangeRate"`
		ConvertedAmount *string            `json:"convertedAmount"`
		Date            *string            `json:"date"`
		Book            schema.Opt[string] `json:"book"`
		Note            schema.Opt[string] `json:"note"`
	}) (result, error) {
		home := s.household.Currency
		exchangeRate, converted, err := s.conversion(in.ExchangeRate, in.ConvertedAmount)
		if err != nil {
			return result{}, err
		}
		current := sync.OnceValues(func() (contract.Settlement, error) { return get(s, contract.OpSettlementsGet, nil, in.ID) })
		b := body{}
		var target *contract.CostBook
		switch {
		case in.Book.V != nil:
			found, err := s.resolveBook(*in.Book.V)
			if err != nil {
				return result{}, err
			}
			target = &found
			if *in.Book.V != "" {
				b["bookId"] = found.ID
			}
		case in.Book.Set:
			b["bookId"] = nil
		case in.From != "" || in.To != "":
			payment, err := current()
			if err != nil {
				return result{}, err
			}
			if payment.BookID != nil && *payment.BookID != "" {
				found, err := get(s, contract.OpCostBooksGet, nil, *payment.BookID)
				if err != nil {
					return result{}, err
				}
				target = &found
			}
		}
		for _, side := range []struct{ name, ref string }{{"from", in.From}, {"to", in.To}} {
			if side.ref != "" {
				p, err := s.resolvePerson(side.ref, target)
				if err != nil {
					return result{}, err
				}
				b.side(side.name, p)
			}
		}
		if in.Amount != nil {
			var currency string
			if in.Currency != nil {
				currency = *in.Currency
			} else {
				payment, err := current()
				if err != nil {
					return result{}, err
				}
				currency = payment.Currency
			}
			amount, err := toMinor(*in.Amount, currency)
			if err != nil {
				return result{}, err
			}
			if amount <= 0 {
				return result{}, invalid("The amount must be positive")
			}
			b["amountMinor"] = amount
		}
		b.set("currency", in.Currency).set("exchangeRate", exchangeRate).set("convertedAmountMinor", converted).
			set("date", in.Date).set("note", in.Note)
		if b, err = changes(b); err != nil {
			return result{}, err
		}
		settlement, err := send(s, contract.OpSettlementsUpdate, b, in.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Saved: " + paidLine(settlement, home) + " on " + settlement.Date + "." + noSettlementRate(home, settlement),
			data:    settlementRow(settlement, home),
		}, nil
	}),
}

// participantsAfter is the people of a book after the roles of given are applied to the ones it has (a book that is not
// a group has every member), as PUT /cost-books/{id}/participants takes them: the ones that stay in their order and the
// new ones after them. For a new book (nobody yet) only members and outside people can be named. A name that fits a
// member and a person outside the household (the book may have both) is ambiguous unless the role says which one is
// meant; the id always does.
func (s *session) participantsAfter(book *contract.CostBook, given *schema.Obj) ([]body, error) {
	type kept struct {
		contract.CostBookParticipant
		removed bool
	}
	var people []*kept
	if book != nil {
		for _, p := range book.Participants {
			people = append(people, &kept{CostBookParticipant: p})
		}
	}
	find := func(fits func(*kept) bool) []*kept {
		return slices.DeleteFunc(slices.Clone(people), func(p *kept) bool { return !fits(p) })
	}
	var added []body
	for _, ref := range given.Keys {
		role, _ := given.M[ref].(string)
		hits := find(func(p *kept) bool { return p.ID == ref })
		if len(hits) == 0 {
			hits = find(func(p *kept) bool { return samePtr(p.Name, ref) })
		}
		if len(hits) > 1 && (role == "member" || role == "outside") {
			fitting := slices.DeleteFunc(slices.Clone(hits), func(p *kept) bool { return p.Outside != (role == "outside") })
			if len(fitting) > 0 {
				hits = fitting
			}
		}
		if len(hits) > 1 {
			return nil, ambiguous("Person", ref, rows(hits, func(p *kept) string {
				where := "member"
				if p.Outside {
					where = "outside"
				}
				return or(p.Name, "null") + " (" + where + ", " + p.ID + ")"
			}))
		}
		var hit *kept
		if len(hits) == 1 {
			hit = hits[0]
		}
		switch {
		case role == "archived" || role == "removed":
			if hit == nil {
				where := "this new book"
				if book != nil {
					where = "the cost book \"" + book.Name + "\""
				}
				labels := joined(people, func(p *kept) string { return personLabel(p.CostBookParticipant) })
				return nil, notFound("\"%s\" is not in %s, so it cannot be %s. People: %s.", ref, where, role, orNone(labels))
			}
			if role == "removed" {
				hit.removed = true
			} else {
				hit.Archived = true
			}
		case hit != nil:
			if hit.Outside != (role == "outside") {
				is, give := "a household member", "member"
				if hit.Outside {
					is, give = "somebody outside the household", "outside"
				}
				return nil, invalid("\"%s\" is %s: give the role %s.", ref, is, give)
			}
			hit.Archived, hit.removed = false, false
		case role == "member":
			userID, err := s.resolveUser(ref)
			if err != nil {
				return nil, err
			}
			if known := find(func(p *kept) bool { return p.UserID != nil && *p.UserID == userID }); len(known) > 0 {
				known[0].Archived, known[0].removed = false, false
			} else {
				added = append(added, body{"userId": userID})
			}
		default:
			added = append(added, body{"name": strings.TrimSpace(ref)})
		}
	}
	out := []body{}
	for _, p := range people {
		if p.removed {
			continue
		}
		b := named(person{p.ID, p.Outside})
		if p.Archived {
			b["archived"] = true
		}
		out = append(out, b)
	}
	return append(out, added...), nil
}

// personLabel is `Carla (outside, archived)`: a person of a cost book with what sets them apart.
func personLabel(p contract.CostBookParticipant) string {
	var apart []string
	if p.Outside {
		apart = append(apart, "outside")
	}
	if p.Archived {
		apart = append(apart, "archived")
	}
	if len(apart) == 0 {
		return or(p.Name, "null")
	}
	return or(p.Name, "null") + " (" + strings.Join(apart, ", ") + ")"
}

var saveCostBook = &tool{
	name:        "save_cost_book",
	title:       "Create or change a cost book",
	description: "Without book creates a cost book (name required); with book (name or id) changes only the fields passed. defaultSplit is the split of entries that name none, taxRelevant lets entries carry a tax class, isDefault: true makes it the book create_cost uses without a book, archived closes it to new entries (its entries still count) or reopens it. people {name: role} makes a group book of those it names (two at least, never split 'ownership', balances of its own): member (a household member), outside (somebody outside the household, added when new), archived (takes no new entries, stays in what they are part of), removed (refused while they are part of entries or payments). People not named stay, so an empty people changes nothing.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"book", text()},
		{"name", text()},
		{"defaultSplit", enum("ownership", "equal", "none").opt()},
		{"taxRelevant", boolean().opt()},
		{"isDefault", boolean().opt()},
		{"archived", boolean().opt()},
		{"people", record(enum("member", "outside", "archived", "removed")).opt()},
	},
	run: handle(func(s *session, in struct {
		Book         string         `json:"book"`
		Name         *string        `json:"name"`
		DefaultSplit *string        `json:"defaultSplit"`
		TaxRelevant  *bool          `json:"taxRelevant"`
		IsDefault    *bool          `json:"isDefault"`
		Archived     *bool          `json:"archived"`
		People       jsontext.Value `json:"people"`
	}) (result, error) {
		// An empty people names nobody: it is not a request to change them (the list of everybody would make a group book).
		people := objectOf(in.People)
		if people != nil && len(people.Keys) == 0 {
			people = nil
		}
		b := body{}
		b.set("name", in.Name).set("taxRelevant", in.TaxRelevant).set("isDefault", in.IsDefault).set("defaultSplitMode", in.DefaultSplit)
		if people != nil && (in.IsDefault != nil && *in.IsDefault || in.DefaultSplit != nil && *in.DefaultSplit == "ownership") {
			// The people come first and make a group book, which refuses both: say so before anything is changed.
			return result{}, invalid("A book with people of its own is a group book: it is never the default book and never splits by ownership. Leave out isDefault: true and defaultSplit: 'ownership', or leave out people.")
		}
		var saved contract.CostBook
		verb := "Created"
		if in.Book != "" {
			verb = "Saved"
			current, err := s.resolveBook(in.Book)
			if err != nil {
				return result{}, err
			}
			b.set("archived", in.Archived)
			if people == nil {
				if _, err := changes(b); err != nil {
					return result{}, err
				}
			}
			saved = current
			if people != nil {
				list, err := s.participantsAfter(&current, people)
				if err != nil {
					return result{}, err
				}
				if saved, err = send(s, contract.OpCostBooksParticipantsPut, body{"participants": list}, current.ID); err != nil {
					return result{}, err
				}
			}
			if len(b) > 0 {
				saved, err = send(s, contract.OpCostBooksUpdate, b, current.ID)
				if err != nil {
					var api *apiError
					var refused *toolError
					if people == nil || !errors.As(err, &api) && !errors.As(err, &refused) {
						return result{}, err
					}
					// The people are saved already and a request cannot be taken back: say so instead of leaving it a surprise.
					code, message := describe(err)
					return result{}, refuse(code, "%s The people of the cost book \"%s\" were already changed; the other fields were not.", message, current.Name)
				}
			}
		} else {
			if _, err := need(in.Name, "name", "a cost book"); err != nil {
				return result{}, err
			}
			if people != nil {
				list, err := s.participantsAfter(nil, people)
				if err != nil {
					return result{}, err
				}
				b["participants"] = list
			}
			var err error
			if saved, err = send(s, contract.OpCostBooksCreate, b); err != nil {
				return result{}, err
			}
		}
		return result{summary: verb + " the cost book \"" + saved.Name + "\".", data: bookRow(saved)}, nil
	}),
}
