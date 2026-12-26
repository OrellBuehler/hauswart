package mcp

import (
	"encoding/json/jsontext"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// receiptTaskIDArg is the receipt task a booking is for; the booking tools of the receipt queue share it.
func receiptTaskIDArg() kind {
	return str().opt().desc("The receipt task (list_ai_tasks) you are booking this for: pass it for everything you book from a task, so the entry is flagged for review and recorded on it (bookedSoFar) and nothing is booked twice. A closed task is refused.")
}

// party is one of the people who paid or bear an entry.
type party struct {
	name, userID, participantID *string
	outside                     bool
	amount                      int64
}

func payersOf(c contract.CostEntry) []party {
	out := []party{}
	for _, p := range c.Payers {
		out = append(out, party{p.Name, p.UserID, p.ParticipantID, p.Outside, p.AmountMinor})
	}
	return out
}

// bearersOf are the people who bear an entry, outside people included; the entries of older servers know members only.
func bearersOf(c contract.CostEntry) []party {
	out := []party{}
	if c.Bearers == nil {
		for _, s := range c.Shares {
			out = append(out, party{name: s.UserName, userID: &s.UserID, amount: s.AmountMinor})
		}
	}
	for _, p := range c.Bearers {
		out = append(out, party{p.Name, p.UserID, p.ParticipantID, p.Outside, p.AmountMinor})
	}
	return out
}

func parties(people []party, currency string) any {
	if len(people) == 0 {
		return nil
	}
	return rows(people, func(p party) string {
		who := firstOf(p.name, p.userID, p.participantID)
		if who == nil {
			who = "null"
		}
		return who.(string) + ": " + money(p.amount, currency)
	})
}

// outsideNames are the names of the people outside the household among people, each once.
func outsideNames(people []party) any {
	var names []*string
	for _, p := range people {
		if p.outside && !slices.ContainsFunc(names, func(n *string) bool { return firstOf(n) == firstOf(p.name) }) {
			names = append(names, p.name)
		}
	}
	if len(names) == 0 {
		return nil
	}
	return names
}

func entryCounts(home string, c contract.CostEntry) bool {
	return counts(home, c.Currency, c.ConvertedAmountMinor.V, c.ConvertedCurrency.V)
}

func costRow(c contract.CostEntry, home string) row {
	payers, bearers := payersOf(c), bearersOf(c)
	// The payer of an entry that is not shared has no name in payers (the member of paidByName paid it all).
	paidBy, several := any(c.PaidByName), any(nil)
	if len(payers) > 1 {
		paidBy, several = nil, parties(payers, c.Currency)
	} else if len(payers) == 1 && payers[0].name != nil {
		paidBy = payers[0].name
	}
	var converted, noRate, defect, tags, source, countsAsExpense, deductible any
	if minor := c.ConvertedAmountMinor.V; minor != nil {
		converted = money(*minor, or(c.ConvertedCurrency.V, home))
	}
	if !entryCounts(home, c) {
		noRate = true
	}
	if c.DefectNumber != nil {
		defect = "#" + strconv.FormatInt(*c.DefectNumber, 10) + " " + or(c.DefectTitle, "null")
	}
	if len(c.Tags) > 0 {
		tags = rows(c.Tags, func(t contract.CostTagRef) string { return t.Name })
	}
	if c.Source != "manual" {
		source = c.Source
	}
	if !c.CountsAsExpense {
		countsAsExpense = false
	}
	if c.Deductible != "unknown" {
		deductible = c.Deductible
	}
	return row{
		{"id", c.ID},
		{"book", c.BookName},
		{"bookTaxRelevant", flag(c.BookTaxRelevant)},
		{"date", c.Date},
		{"title", c.Title},
		{"amount", money(c.AmountMinor, c.Currency)},
		{"exchangeRate", c.ExchangeRate.V},
		{"converted", converted},
		{"noRate", noRate},
		{"category", c.Category},
		{"payee", c.Payee},
		{"paidBy", paidBy},
		{"payers", several},
		{"split", c.SplitMode},
		{"shares", parties(bearers, c.Currency)},
		{"outside", outsideNames(append(payers, bearers...))},
		{"asset", c.AssetName},
		{"room", c.RoomName},
		{"defect", defect},
		{"tags", tags},
		{"source", source},
		{"countsAsExpense", countsAsExpense},
		{"deductible", deductible},
		{"needsReview", flag(c.ReviewNeeded)},
		{"receiptTask", c.ReceiptTaskID},
		{"notes", c.Notes},
	}
}

var listCosts = &tool{
	name:        "list_costs",
	title:       "List costs",
	description: "Cost entries of the household's books (the apartment, groceries and everyday spending, the car ...), newest first. Amounts are decimals in the entry's currency: positive = expense, negative = refund. Filters: book (a name or id, see list_cost_books), year or from/to, category, asset and room (id or name), paidBy (me, a name or id; in a group book one of its people), tag (a tag name or id, see list_cost_tags), q (text in title, payee, notes), reviewNeeded (true: only the entries a person still has to review, such as those booked from a receipt; they carry needsReview). Source recurring: booked by a recurring cost (list_cost_recurrences); finance_transaction or finance_bill: from a finance app; else entered by hand. Rows carry payers (when several paid), converted and exchangeRate, outside (people outside the household) and noRate (another currency without a rate: in no balance or total). Totals and who owes whom are in cost_summary and get_balances.",
	mode:        reading,
	input: fields{
		{"book", text()},
		{"year", safeInt().min(1990).max(2200).opt()},
		{"from", date().opt()},
		{"to", date().opt()},
		{"category", enum(contract.CostCategories...).opt()},
		{"asset", text()},
		{"room", text()},
		{"paidBy", text()},
		{"tag", text()},
		{"q", str().trim().opt()},
		{"reviewNeeded", boolean().opt()},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Book         string  `json:"book"`
		Year         *int64  `json:"year"`
		From         *string `json:"from"`
		To           *string `json:"to"`
		Category     *string `json:"category"`
		Asset        string  `json:"asset"`
		Room         string  `json:"room"`
		PaidBy       string  `json:"paidBy"`
		Tag          string  `json:"tag"`
		Q            *string `json:"q"`
		ReviewNeeded *bool   `json:"reviewNeeded"`
		Limit        int64   `json:"limit"`
		Cursor       *string `json:"cursor"`
	}) (result, error) {
		q := query{"year": in.Year, "from": in.From, "to": in.To, "category": in.Category, "q": in.Q,
			"reviewNeeded": in.ReviewNeeded, "limit": in.Limit, "cursor": in.Cursor}
		var book *contract.CostBook
		if in.Book != "" {
			b, err := s.resolveBook(in.Book)
			if err != nil {
				return result{}, err
			}
			book, q["bookId"] = &b, b.ID
		}
		if in.Asset != "" {
			id, err := s.assetID(in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"] = id
		}
		if in.Room != "" {
			id, err := s.roomID(in.Room)
			if err != nil {
				return result{}, err
			}
			q["roomId"] = id
		}
		if in.PaidBy != "" {
			p, err := s.resolvePerson(in.PaidBy, book)
			if err != nil {
				return result{}, err
			}
			q["paidBy"] = p.id
		}
		if in.Tag != "" {
			tag, err := s.resolveTag(in.Tag)
			if err != nil {
				return result{}, err
			}
			q["tagId"] = tag.ID
		}
		page, err := get(s, contract.OpCostsList, q)
		if err != nil {
			return result{}, err
		}
		home := s.household.Currency
		uncounted := 0
		for _, c := range page.Items {
			if !entryCounts(home, c) {
				uncounted++
			}
		}
		summary := plural(len(page.Items), "cost entry", "cost entries") + "."
		if uncounted > 0 {
			summary += " " + strconv.Itoa(uncounted) + " in another currency without an exchange rate count in no balance or total (update_cost sets one)."
		}
		return result{
			summary: summary + moreHint(page.NextCursor),
			data: row{
				{"costs", rows(page.Items, func(c contract.CostEntry) row { return costRow(c, home) })},
				{"nextCursor", page.NextCursor},
			},
		}, nil
	}),
}

var costSummary = &tool{
	name:        "cost_summary",
	title:       "Costs of a year",
	description: "What a year cost: expense total (mortgage repayments are equity and counted separately), per category, per month, the assets with the highest costs, the tax classes (maintenance = deductible, investment = not; only books that are tax relevant have them), and the settlement of the year between the people (who paid what, who owes whom, among the book's people for a group book; recorded payments are not part of it, get_balances has the running balance with them). Default year: the current one. With asset (id, name or a vehicle's plate), book (name or id) or tag (name or id, see list_cost_tags) everything is that asset's, book's or tag's alone.",
	mode:        reading,
	input: fields{
		{"year", safeInt().min(1990).max(2200).opt()},
		{"asset", text()},
		{"book", text()},
		{"tag", text()},
	},
	run: handle(func(s *session, in struct {
		Year  *int64 `json:"year"`
		Asset string `json:"asset"`
		Book  string `json:"book"`
		Tag   string `json:"tag"`
	}) (result, error) {
		q := query{"year": in.Year}
		var assetName, bookName, tagName string
		if in.Asset != "" {
			asset, err := s.resolveAsset(in.Asset)
			if err != nil {
				return result{}, err
			}
			assetName, q["assetId"] = asset.Name, asset.ID
		}
		if in.Book != "" {
			book, err := s.resolveBook(in.Book)
			if err != nil {
				return result{}, err
			}
			bookName, q["bookId"] = book.Name, book.ID
		}
		if in.Tag != "" {
			tag, err := s.resolveTag(in.Tag)
			if err != nil {
				return result{}, err
			}
			tagName, q["tagId"] = tag.Name, tag.ID
		}
		sum, err := get(s, contract.OpCostsSummary, q)
		if err != nil {
			return result{}, err
		}
		m := func(minor int64) string { return money(minor, sum.Currency) }
		scope := strings.Join(slices.DeleteFunc([]string{bookName, assetName, tagName}, func(n string) bool { return n == "" }), ", ")
		if scope != "" {
			scope = " (" + scope + ")"
		}
		group := sum.Group != nil && *sum.Group && sum.Parties != nil && sum.SuggestedTransfers != nil
		var transfers []transfer
		var people []row
		if group {
			for _, t := range sum.SuggestedTransfers {
				transfers = append(transfers, groupTransfer(t))
			}
			people = rows(sum.Parties, func(p contract.PartyBalance) row { return partyRow(p, m) })
		} else {
			for _, t := range sum.Settlement {
				transfers = append(transfers, transfer{from: firstOf(t.FromName, &t.FromUserID), to: firstOf(t.ToName, &t.ToUserID), amount: t.AmountMinor})
			}
			people = rows(sum.People, func(p contract.CostsSummaryPeople) row {
				return row{{"person", or(p.UserName, p.UserID)}, {"paid", m(p.PaidMinor)}, {"share", m(p.ShareMinor)}, {"balance", m(p.BalanceMinor)}}
			})
		}
		owing := "; nothing to settle"
		if len(transfers) > 0 {
			owing = "; " + strings.Join(rows(transfers, func(t transfer) string {
				return t.from.(string) + " owes " + t.to.(string) + " " + m(t.amount)
			}), ", ")
		}
		return result{
			summary: strconv.FormatInt(sum.Year, 10) + scope + ": " + m(sum.ExpenseTotalMinor) + " in expenses" + owing + ".",
			data: row{
				{"year", sum.Year},
				{"currency", sum.Currency},
				{"expenseTotal", m(sum.ExpenseTotalMinor)},
				{"equityTotal", m(sum.EquityTotalMinor)},
				{"byCategory", rows(sum.ByCategory, func(c contract.DashboardCostsByCategory) row {
					return row{{"category", c.Category}, {"total", m(c.TotalMinor)}, {"count", c.Count}}
				})},
				{"byMonth", rows(sum.ByMonth, func(x contract.CostsSummaryByMonth) row {
					return row{{"month", x.Month}, {"total", m(x.TotalMinor)}}
				})},
				{"topAssets", rows(sum.ByAsset, func(x contract.CostsSummaryByAsset) row {
					return row{{"asset", x.AssetName}, {"total", m(x.TotalMinor)}, {"count", x.Count}}
				})},
				{"byDeductible", rows(sum.ByDeductible, func(x contract.CostsSummaryByDeductible) row {
					return row{{"deductible", x.Deductible}, {"total", m(x.TotalMinor)}}
				})},
				{"people", people},
				{"settlement", rows(transfers, func(t transfer) row { return t.row(m) })},
				{"otherCurrencyEntries", count(sum.OtherCurrencyCount)},
				{"splitEntriesWithoutPayer", count(sum.UnassignedPayerCount)},
			},
		}, nil
	}),
}

// costFields are the arguments create_cost and update_cost take alike; the rest differs in what may be cleared.
type costInput struct {
	Title           *string        `json:"title"`
	Amount          *string        `json:"amount"`
	Currency        *string        `json:"currency"`
	ConvertedAmount *string        `json:"convertedAmount"`
	Category        *string        `json:"category"`
	Date            *string        `json:"date"`
	PaidBy          string         `json:"paidBy"`
	Payers          jsontext.Value `json:"payers"`
	Book            string         `json:"book"`
	Split           *string        `json:"split"`
	Participants    []string       `json:"participants"`
	Shares          jsontext.Value `json:"shares"`
	ByParts         bool           `json:"byParts"`
	Tags            []string       `json:"tags"`
	Deductible      *string        `json:"deductible"`
	CountsAsExpense *bool          `json:"countsAsExpense"`
}

// check refuses the arguments about who paid and bears that do not go together.
func (in costInput) check() error {
	if in.PaidBy != "" && in.Payers != nil {
		return invalid("Give paidBy or payers, not both.")
	}
	if in.Shares != nil && (in.Participants != nil || in.Split != nil) {
		return invalid("shares make the split custom: leave out split and participants.")
	}
	// byParts counts the parts of shares; next to payers alone it would change nothing, so it is refused.
	if in.ByParts && in.Shares == nil {
		return invalid("byParts says that shares are parts ({Anna: 2, Ben: 1}): give shares with it. payers are amounts, never parts.")
	}
	return nil
}

func (in costInput) namesPeople() bool {
	return in.PaidBy != "" || in.Participants != nil || in.Payers != nil || in.Shares != nil
}

// tagIDs are the ids of the named tags; an unknown one is an error. Without tags it is nil.
func (s *session) tagIDs(refs []string) ([]string, error) {
	if refs == nil {
		return nil, nil
	}
	ids := make([]string, len(refs))
	for i, ref := range refs {
		tag, err := s.resolveTag(ref)
		if err != nil {
			return nil, err
		}
		ids[i] = tag.ID
	}
	return ids, nil
}

// savedLine is `Booked` or `Saved`, the amount and what it came to in the household currency, and a warning when it
// counts in nothing.
func savedLine(verb string, c contract.CostEntry, home, tail string) string {
	line := verb + " " + money(c.AmountMinor, c.Currency) + convertedText(home, c.ConvertedAmountMinor.V, c.ConvertedCurrency.V, c.ExchangeRate.V) +
		" \"" + c.Title + "\" (" + c.Category + ") in " + c.BookName + tail + "."
	if !entryCounts(home, c) {
		line += " " + noRate
	}
	return line
}

var createCost = &tool{
	name:        "create_cost",
	title:       "Book a cost",
	description: "Books an expense (negative amount: a refund). amount is a decimal such as '123.45' in the household currency unless currency is given; for another currency add exchangeRate (household units per 1 unit, '0.9432') or convertedAmount (what the bank charged, in the household currency), else it counts in no balance or total (whoami shows the last rates). category is required. book is a cost book by name or id (list_cost_books; the default book when omitted). People are names, ids or 'me'; in a group book its people, outside ones too. paidBy defaults to the token's user; payers {person: amount} for several. split is 'ownership', 'equal' or 'none'; omitted, the book's default applies. participants split equally among those only (implies 'equal'); shares {person: amount} by exact amounts, or with byParts: true by parts ({Anna: 2, Ben: 1}). payers and shares add up to amount, positive also for a refund. date defaults to today. asset, room by name. deductible: maintenance (tax deductible) or investment, only in tax relevant books; countsAsExpense is false for mortgage repayments by default. tags: names or ids (list_cost_tags); an unknown tag is an error, nothing is booked. Check list_costs first to avoid booking twice. For a receipt task pass receiptTaskId.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"title", str().trim()},
		{"amount", str().trim().desc("Decimal amount, e.g. '123.45'; negative for a refund")},
		{"category", oneOf(contract.CostCategories...).desc("One of the categories of list_costs")},
		{"date", date().opt()},
		{"currency", str().pattern(`^[A-Z]{3}$`, "Invalid string: must match pattern /^[A-Z]{3}$/").opt()},
		{"exchangeRate", text()},
		{"convertedAmount", text()},
		{"asset", text()},
		{"room", text()},
		{"payee", text()},
		{"notes", markdown()},
		{"paidBy", text()},
		{"payers", loose().opt()},
		{"book", text()},
		{"split", enum("ownership", "equal", "none").opt()},
		{"participants", array(str()).min(1).max(20).opt()},
		{"shares", loose().opt()},
		{"byParts", boolean().opt()},
		{"tags", array(str()).max(10).opt()},
		{"deductible", enum(contract.CostDeductibleValues...).opt()},
		{"countsAsExpense", boolean().opt()},
		{"receiptTaskId", receiptTaskIDArg()},
	},
	run: handle(func(s *session, in struct {
		costInput
		ExchangeRate  *string `json:"exchangeRate"`
		Asset         string  `json:"asset"`
		Room          string  `json:"room"`
		Payee         *string `json:"payee"`
		Notes         *string `json:"notes"`
		ReceiptTaskID *string `json:"receiptTaskId"`
	}) (result, error) {
		home := s.household.Currency
		unit := or(in.Currency, home)
		amount, err := toMinor(*in.Amount, unit)
		if err != nil {
			return result{}, err
		}
		if err := in.check(); err != nil {
			return result{}, err
		}
		exchangeRate, converted, err := s.conversion(schema.Maybe(in.ExchangeRate), in.ConvertedAmount)
		if err != nil {
			return result{}, err
		}
		if unit == home && (in.ExchangeRate != nil || in.ConvertedAmount != nil) {
			return result{}, invalid("exchangeRate and convertedAmount are for an amount in another currency than %s: pass currency.", home)
		}
		b := body{"amountMinor": amount, "idempotencyKey": s.newKey()}
		b.set("title", in.Title).set("category", in.Category).set("date", in.Date).set("payee", in.Payee).set("notes", in.Notes).
			set("currency", in.Currency).set("exchangeRate", exchangeRate.V).set("convertedAmountMinor", converted).
			set("deductible", in.Deductible).set("countsAsExpense", in.CountsAsExpense).set("receiptTaskId", in.ReceiptTaskID)
		if in.Asset != "" {
			if b["assetId"], err = s.assetID(in.Asset); err != nil {
				return result{}, err
			}
		}
		if in.Room != "" {
			if b["roomId"], err = s.roomID(in.Room); err != nil {
				return result{}, err
			}
		}
		var book *contract.CostBook
		if in.Book != "" || in.namesPeople() {
			var found contract.CostBook
			if in.Book != "" {
				found, err = s.resolveBook(in.Book)
			} else {
				found, err = s.defaultBook()
			}
			if err != nil {
				return result{}, err
			}
			book, b["bookId"] = &found, found.ID
		}
		tags, err := s.tagIDs(in.Tags)
		if err != nil {
			return result{}, err
		}
		b.set("tagIds", tags)
		var paid *person
		if in.PaidBy != "" {
			p, err := s.resolvePerson(in.PaidBy, book)
			if err != nil {
				return result{}, err
			}
			paid = &p
		}
		var bearers []person
		if in.Participants != nil {
			if bearers, err = s.resolvePeople(in.Participants, book); err != nil {
				return result{}, err
			}
		}
		whole := max(amount, -amount)
		switch {
		case in.Payers != nil:
			if b["payers"], err = s.amountsByPerson(book, "payers", in.Payers, whole, unit, false); err != nil {
				return result{}, err
			}
		case paid != nil:
			b.paidByOf(*paid)
		default:
			b["paidByUserId"] = s.me.ID
		}
		switch {
		case in.Shares != nil:
			if b["shareAmounts"], err = s.amountsByPerson(book, "shares", in.Shares, whole, unit, in.ByParts); err != nil {
				return result{}, err
			}
			b["splitMode"] = "custom"
		case in.Split != nil:
			b["splitMode"] = *in.Split
		case bearers != nil:
			b["splitMode"] = "equal"
		}
		b.narrowTo(bearers)
		cost, err := send(s, contract.OpCostsCreate, b)
		if err != nil {
			return result{}, err
		}
		paidBy := or(cost.PaidByName, "nobody")
		if len(cost.Payers) > 1 {
			paidBy = strings.Join(rows(cost.Payers, func(p contract.CostPayer) string {
				return or(p.Name, "null") + " " + money(p.AmountMinor, cost.Currency)
			}), " + ")
		} else if len(cost.Payers) == 1 {
			paidBy = or(cost.Payers[0].Name, paidBy)
		}
		return result{summary: savedLine("Booked", cost, home, ", paid by "+paidBy), data: costRow(cost, home)}, nil
	}),
}

var updateCost = &tool{
	name:        "update_cost",
	title:       "Change a cost entry",
	description: "Changes a cost entry (id from list_costs); only the fields passed change, null clears asset, room, payee, notes or exchangeRate (the conversion). Fields as in create_cost, people being those of the entry's book (or of book when it moves); payers or paidBy replace who paid, shares, participants or split replace the split. book moves the entry to another open book, tags replace its tags, reviewed: true marks it as reviewed (clears needsReview). The amount, currency and date of an entry a fuel fill booked change with update_fuel_log.",
	mode:        updating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"id", str()},
		{"title", text()},
		{"amount", text()},
		{"currency", text()},
		{"exchangeRate", clearable()},
		{"convertedAmount", text()},
		{"category", oneOf(contract.CostCategories...).opt()},
		{"date", date().opt()},
		{"asset", clearable()},
		{"room", clearable()},
		{"payee", clearable()},
		{"notes", clearable().desc("Markdown")},
		{"paidBy", text()},
		{"payers", loose().opt()},
		{"book", text()},
		{"split", enum("ownership", "equal", "none").opt()},
		{"participants", array(str()).min(1).max(20).opt()},
		{"shares", loose().opt()},
		{"byParts", boolean().opt()},
		{"tags", array(str()).opt()},
		{"deductible", enum(contract.CostDeductibleValues...).opt()},
		{"countsAsExpense", boolean().opt()},
		{"reviewed", yes().opt()},
	},
	run: handle(func(s *session, in struct {
		costInput
		ID           string             `json:"id"`
		ExchangeRate schema.Opt[string] `json:"exchangeRate"`
		Asset        schema.Opt[string] `json:"asset"`
		Room         schema.Opt[string] `json:"room"`
		Payee        schema.Opt[string] `json:"payee"`
		Notes        schema.Opt[string] `json:"notes"`
		Reviewed     bool               `json:"reviewed"`
	}) (result, error) {
		home := s.household.Currency
		if err := in.check(); err != nil {
			return result{}, err
		}
		exchangeRate, converted, err := s.conversion(in.ExchangeRate, in.ConvertedAmount)
		if err != nil {
			return result{}, err
		}
		// The entry as it is, asked for only when an argument needs it.
		current := sync.OnceValues(func() (contract.CostEntry, error) { return get(s, contract.OpCostsGet, nil, in.ID) })
		unit := func() (string, error) {
			if in.Currency != nil {
				return *in.Currency, nil
			}
			c, err := current()
			return c.Currency, err
		}
		b := body{}
		var amount *int64
		if in.Amount != nil {
			currency, err := unit()
			if err != nil {
				return result{}, err
			}
			minor, err := toMinor(*in.Amount, currency)
			if err != nil {
				return result{}, err
			}
			amount = &minor
		}
		whole := func() (int64, error) {
			if amount != nil {
				return max(*amount, -*amount), nil
			}
			c, err := current()
			return max(c.AmountMinor, -c.AmountMinor), err
		}
		asset, err := idOf(in.Asset, s.assetID)
		if err != nil {
			return result{}, err
		}
		room, err := idOf(in.Room, s.roomID)
		if err != nil {
			return result{}, err
		}
		var target *contract.CostBook
		if in.Book != "" || in.namesPeople() {
			var found contract.CostBook
			if in.Book != "" {
				found, err = s.resolveBook(in.Book)
				b["bookId"] = found.ID
			} else {
				var c contract.CostEntry
				if c, err = current(); err == nil {
					found, err = get(s, contract.OpCostBooksGet, nil, c.BookID)
				}
			}
			if err != nil {
				return result{}, err
			}
			target = &found
		}
		tags, err := s.tagIDs(in.Tags)
		if err != nil {
			return result{}, err
		}
		var paid *person
		if in.PaidBy != "" {
			p, err := s.resolvePerson(in.PaidBy, target)
			if err != nil {
				return result{}, err
			}
			paid = &p
		}
		var bearers []person
		if in.Participants != nil {
			if bearers, err = s.resolvePeople(in.Participants, target); err != nil {
				return result{}, err
			}
		}
		for _, list := range []struct {
			field, key string
			given      jsontext.Value
			byParts    bool
		}{{"payers", "payers", in.Payers, false}, {"shares", "shareAmounts", in.Shares, in.ByParts}} {
			if list.given == nil {
				continue
			}
			total, err := whole()
			if err != nil {
				return result{}, err
			}
			currency, err := unit()
			if err != nil {
				return result{}, err
			}
			if b[list.key], err = s.amountsByPerson(target, list.field, list.given, total, currency, list.byParts); err != nil {
				return result{}, err
			}
		}
		// One person who paid it all replaces the payers: a bare paidBy that equals the main payer would change nothing.
		if in.Payers == nil && paid != nil {
			total, err := whole()
			if err != nil {
				return result{}, err
			}
			one := named(*paid)
			one["amountMinor"] = total
			b["payers"] = []body{one}
		}
		switch {
		case in.Shares != nil:
			b["splitMode"] = "custom"
		case in.Split != nil:
			b["splitMode"] = *in.Split
		case bearers != nil:
			b["splitMode"] = "equal"
		}
		b.narrowTo(bearers)
		b.set("title", in.Title).set("amountMinor", amount).set("currency", in.Currency).set("exchangeRate", exchangeRate).
			set("convertedAmountMinor", converted).set("category", in.Category).set("date", in.Date).set("assetId", asset).
			set("roomId", room).set("payee", in.Payee).set("notes", in.Notes).set("tagIds", tags).set("deductible", in.Deductible).
			set("countsAsExpense", in.CountsAsExpense)
		if !in.Reviewed {
			if _, err := changes(b); err != nil {
				return result{}, err
			}
		}
		var cost contract.CostEntry
		if len(b) > 0 {
			if cost, err = send(s, contract.OpCostsUpdate, b, in.ID); err != nil {
				return result{}, err
			}
		}
		if in.Reviewed {
			if cost, err = get(s, contract.OpCostsReview, nil, in.ID); err != nil {
				return result{}, err
			}
		}
		return result{summary: savedLine("Saved", cost, home, ""), data: costRow(cost, home)}, nil
	}),
}
