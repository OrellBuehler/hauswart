package core

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/schema"
	"github.com/orellbuehler/hauswart/internal/sheet"
)

type importIssue = contract.CostImportResultRowError

// rowIssue is an error or warning of a row; field and value may be "".
func rowIssue(field, code, message, value string) importIssue {
	if js.Len(value) > 100 {
		value = js.Cut(value, 100) + "…"
	}
	return importIssue{Field: filled(&field), Code: code, Message: message, Value: filled(&value)}
}

type importBook struct {
	ID, Name, Slug        string
	Archived, TaxRelevant bool
	DefaultSplitMode      string
}

// rowContext is everything a row is read against, the same for every row of a sheet.
type rowContext struct {
	today            string
	date1904         bool
	columns          importColumns
	persons          contract.CostImportPersonsInput
	dateOrder        string
	decimalSeparator string
	book             importBook
	paidByUserID     *string
	category         string
	currency         string
	splitMode        *string
	// people is every household member.
	people      []money.Person
	names       memberNames
	categoryMap map[string]string
	// bookMap holds the request's map, keyed by normalized text; bookOfText finds a book by it, its name or its slug.
	bookMap    map[string]importBook
	bookOfText func(string) (importBook, bool)
	// The lookups of the hauswart CSV's links answer "" for a name that is missing or not unique.
	assetOfText, roomOfText, defectOfText func(string) string
	overrides                             map[int64]string
	// keyOf is the idempotency key of a part of a row (`e0`, `e1`, ... for entries, `p` for a payment).
	keyOf func(row int64, part string) string
}

type importEntry struct {
	// request is what an entry is booked with, without the tags (those that do not exist yet are created when booking).
	request contract.CreateCostRequest
	display contract.CostImportResultRowEntry
}

type importPayment struct {
	request contract.CreateSettlementRequest
	display contract.CostImportResultRowPayment
}

// rowTexts are what a row names that the request's maps are about: the texts that matched nothing, and the keys of the
// map entries that resolved a text.
type rowTexts struct {
	category, book string
	people         []string
}

type rowPlan struct {
	row       int64
	override  string
	isPayment bool
	summary   contract.CostImportResultRowSummary
	entries   []importEntry
	payment   *importPayment
	errors    []importIssue
	warnings  []importIssue
	unmatched rowTexts
	mapped    rowTexts
	tags      []string
}

var paymentWords = []string{"zahlung", "payment", "rückzahlung", "repayment", "ausgleich", "ausgleichszahlung",
	"schuldenausgleich", "überweisung", "transfer", "settle up", "settlement"}

var deductibleTexts = map[string]string{
	"unknown": "unknown", "unbekannt": "unknown", "maintenance": "maintenance", "unterhalt": "maintenance",
	"werterhaltend": "maintenance", "investment": "investment", "investition": "investment", "wertvermehrend": "investment",
	"no": "no", "nein": "no", "nicht abzugsfähig": "no",
}

var splitTexts = map[string]string{
	"ownership": "ownership", "eigentum": "ownership", "nach eigentum": "ownership", "equal": "equal", "gleich": "equal",
	"gleichmässig": "equal", "gleichmäßig": "equal", "none": "none", "keine": "none", "nicht geteilt": "none",
	"custom": "custom", "individuell": "custom",
}

type personRow struct {
	// share and paid are magnitudes; net is signed: positive paid more than their share.
	share, paid, net []personValue
}

// readPersons adds up the values of the per-person columns per member and role. A column of somebody who is not a
// member must be empty or zero; shares and payments are magnitudes and must not mix signs (a refund may be written
// negative).
func readPersons(cells []sheet.Cell, ctx *rowContext, exponent int, errors *[]importIssue) personRow {
	sums := map[string]map[string]int64{"share": {}, "paid": {}, "net": {}}
	// The order in which the members of each role appear.
	order := map[string][]string{}
	for _, column := range ctx.persons.Columns {
		cell := cellAt(cells, int(column.Column))
		if cell.Kind == sheet.Empty {
			continue
		}
		unit := exponent
		if column.Role == contract.CostImportPersonRoleShare && ctx.persons.ShareUnit != "amount" {
			unit = 2
		}
		value, _ := amountOfCell(cell, unit, ctx.decimalSeparator)
		text := textOfCell(cell, ctx.date1904)
		switch {
		case !value.ok && value.ambiguous:
			*errors = append(*errors, rowIssue("persons", contract.CostImportRowCodeAmountAmbiguous,
				"The value reads both ways (1.234 or 1,234); set the decimal separator", text))
		case !value.ok:
			*errors = append(*errors, rowIssue("persons", contract.CostImportRowCodeInvalidShare, "Not an amount", text))
		case value.fine == 0:
		case column.UserID == nil:
			*errors = append(*errors, rowIssue("persons", contract.CostImportRowCodeNonMemberValue,
				"A column of somebody who is not a member of the household has a value", text))
		default:
			sum, seen := sums[column.Role][*column.UserID]
			if !seen {
				order[column.Role] = append(order[column.Role], *column.UserID)
			}
			sums[column.Role][*column.UserID] = sum + value.fine
		}
	}
	values := func(role string) []personValue {
		var out []personValue
		for _, id := range order[role] {
			out = append(out, personValue{id, sums[role][id]})
		}
		return out
	}
	magnitudes := func(role string) []personValue {
		out := slices.DeleteFunc(values(role), func(v personValue) bool { return v.fine == 0 })
		if slices.ContainsFunc(out, func(v personValue) bool { return v.fine > 0 }) &&
			slices.ContainsFunc(out, func(v personValue) bool { return v.fine < 0 }) {
			*errors = append(*errors, rowIssue("persons", contract.CostImportRowCodeInvalidShare,
				"Positive and negative values in one row", ""))
			return nil
		}
		for i := range out {
			out[i].fine = max(out[i].fine, -out[i].fine)
		}
		return out
	}
	return personRow{share: magnitudes("share"), paid: magnitudes("paid"), net: values("net")}
}

// netSplit reads Splitwise's columns, each person's balance change (paid minus share). The payer is the payer column's
// person, else the one person whose balance went up; they paid the whole amount, and everybody's share is what they paid
// minus their change. The changes must cancel out within one minor unit per person.
func netSplit(absMinor int64, refund bool, values []personValue, payerOfColumn *string) (payer string, out importParts) {
	sign := int64(1)
	if refund {
		sign = -1
	}
	nonzero := slices.DeleteFunc(slices.Clone(values), func(v personValue) bool { return v.fine == 0 })
	total := int64(0)
	for _, v := range nonzero {
		total += v.fine
	}
	wrong := importParts{code: contract.CostImportRowCodeSharesDoNotAddUp}
	if max(total, -total) > int64(max(1, len(nonzero)))*importFine {
		return "", wrong
	}
	gained := slices.DeleteFunc(slices.Clone(nonzero), func(v personValue) bool { return sign*v.fine <= 0 })
	switch {
	case payerOfColumn != nil:
		payer = *payerOfColumn
	case len(gained) == 1:
		payer = gained[0].userID
	default:
		return "", importParts{code: contract.CostImportRowCodePayerUndetermined}
	}
	change := map[string]int64{}
	people := []string{}
	for _, v := range nonzero {
		change[v.userID] = sign * v.fine
		people = append(people, v.userID)
	}
	if !slices.Contains(people, payer) {
		people = append(people, payer)
	}
	var shares []personValue
	for _, id := range people {
		share := -change[id]
		if id == payer {
			share += absMinor * importFine
		}
		if share < -importFine {
			return "", wrong
		}
		if share > 0 {
			shares = append(shares, personValue{id, share})
		}
	}
	out = partsFromAmounts(absMinor, shares)
	if out.code != "" {
		return "", wrong
	}
	return payer, out
}

// The fields a payment between two people does not use: their errors do not stop it.
var notForPayments = []string{contract.CostImportFieldTags, contract.CostImportFieldSplit,
	contract.CostImportFieldCountsAsExpense, contract.CostImportFieldDeductible}

// cut is text cut to n characters, with a warning.
func (p *rowPlan) cut(text string, n int, field, code, message, value string) string {
	if js.Len(text) <= n {
		return text
	}
	p.warnings = append(p.warnings, rowIssue(field, code, message, value))
	return js.Trim(js.Cut(text, n))
}

// interpretRow reads one data row of a sheet with the mapping: what it would book (one entry, one per payer, or a
// payment between two people) and its errors and warnings. Nothing is looked up in the database beyond what ctx carries.
func interpretRow(cells []sheet.Cell, rowNumber int64, ctx *rowContext) *rowPlan {
	p := &rowPlan{row: rowNumber, override: ctx.overrides[rowNumber], tags: []string{},
		entries: []importEntry{}, errors: []importIssue{}, warnings: []importIssue{}}
	fail := func(field, code, message, value string) {
		p.errors = append(p.errors, rowIssue(field, code, message, value))
	}
	warn := func(field, code, message, value string) {
		p.warnings = append(p.warnings, rowIssue(field, code, message, value))
	}
	cellOf := func(field string) sheet.Cell {
		c, mapped := ctx.columns[field]
		if !mapped {
			return sheet.Cell{}
		}
		cell := cellAt(cells, c)
		// A dash alone stands for "nothing" (Splid writes one for no date and no category).
		if cell.Kind == sheet.Text && js.Len(cell.Text) <= 8 {
			if t := js.Trim(cell.Text); t == "-" || t == "–" || t == "—" {
				return sheet.Cell{}
			}
		}
		return cell
	}
	textOf := func(field string) string { return textOfCell(cellOf(field), ctx.date1904) }

	// Currency first: the amount's precision depends on it.
	currency := ctx.currency
	amountCell := cellOf("amount")
	if text := textOf("currency"); text != "" {
		if code := currencyOfText(text); code != "" {
			currency = code
		} else {
			fail("currency", contract.CostImportRowCodeInvalidCurrency, "Not a currency", text)
		}
	} else if amountCell.Kind == sheet.Text {
		if peek := readAmountText(amountCell.Text, ctx.decimalSeparator); peek.ok && peek.currency != "" {
			currency = peek.currency
		}
	}
	exponent, err := money.CurrencyExponent(currency)
	if err != nil {
		exponent = 2
	}

	book := ctx.book
	if text := textOf("book"); text != "" {
		if key := normalizeHeader(text); key != "" {
			if _, ok := ctx.bookMap[key]; ok {
				p.mapped.book = key
			}
		}
		hit, found := ctx.bookOfText(text)
		switch {
		case !found:
			p.unmatched.book = text
			fail("book", contract.CostImportRowCodeUnknownBook, "No cost book of that name", text)
		case hit.Archived:
			fail("book", contract.CostImportRowCodeBookArchived, "The cost book is archived", text)
		default:
			book = hit
		}
	}

	var amountMinor *int64
	amount, present := amountOfCell(amountCell, exponent, ctx.decimalSeparator)
	amountText := textOfCell(amountCell, ctx.date1904)
	switch {
	case !present:
		fail("amount", contract.CostImportRowCodeMissingValue, "The amount is missing", "")
	case !amount.ok && amount.ambiguous:
		fail("amount", contract.CostImportRowCodeAmountAmbiguous,
			"The amount reads both ways (1.234 or 1,234); set the decimal separator", amountText)
	case !amount.ok:
		fail("amount", contract.CostImportRowCodeInvalidAmount, "Not an amount", amountText)
	case amount.percent:
		fail("amount", contract.CostImportRowCodeInvalidAmount, "A percentage is not an amount", amountText)
	default:
		switch rounded := minorOfFine(amount.fine); {
		case rounded == 0:
			fail("amount", contract.CostImportRowCodeZeroAmount, "The amount is zero", amountText)
		case max(rounded, -rounded) > contract.MaxCostMinor:
			fail("amount", contract.CostImportRowCodeAmountOutOfRange, "The amount is too large", amountText)
		default:
			amountMinor = &rounded
			if amount.fine%importFine != 0 {
				warn("amount", contract.CostImportRowCodeAmountRounded,
					"The amount has more decimals than "+currency+" has and was rounded", amountText)
			}
		}
	}

	var date *string
	dateCell := cellOf("date")
	if created := cellOf("createdOn"); dateCell.Kind == sheet.Empty && created.Kind != sheet.Empty {
		dateCell = created
		warn("date", contract.CostImportRowCodeDateFromCreated, "No date: the day the row was created is taken",
			textOfCell(dateCell, ctx.date1904))
	}
	switch read, present := dateOfCell(dateCell, ctx.date1904, ctx.dateOrder, ctx.today); {
	case !present:
		fail("date", contract.CostImportRowCodeMissingValue, "The date is missing", "")
	case read.code != "":
		message := "Not a date"
		switch read.code {
		case contract.CostImportRowCodeDateAmbiguous:
			message = "The date reads both ways (day or month first); set the date order"
		case contract.CostImportRowCodeDateOutOfRange:
			message = "The date is before 1990 or more than a year ahead"
		}
		fail("date", read.code, message, textOfCell(dateCell, ctx.date1904))
	default:
		date = &read.date
	}

	payee := p.cut(textOf("payee"), contract.CostPayeeMax, "payee", contract.CostImportRowCodePayeeTruncated,
		fmt.Sprintf("The payee was cut to %d characters", contract.CostPayeeMax), "")
	notes := p.cut(textOf("notes"), contract.CostNotesMax, "notes", contract.CostImportRowCodeNotesTruncated,
		fmt.Sprintf("The notes were cut to %d characters", contract.CostNotesMax), "")
	title := textOf("title")
	title = p.cut(title, contract.CostTitleMax, "title", contract.CostImportRowCodeTitleTruncated,
		fmt.Sprintf("The title was cut to %d characters", contract.CostTitleMax), title)

	category := ctx.category
	categoryText := textOf("category")
	paymentCategory := categoryText != "" && slices.Contains(paymentCategories, normalizeHeader(categoryText))
	if categoryText != "" && !paymentCategory {
		if key := normalizeHeader(categoryText); key != "" {
			if _, ok := ctx.categoryMap[key]; ok {
				p.mapped.category = key
			}
		}
		if hit := categoryOfText(categoryText, ctx.categoryMap); hit != "" {
			category = hit
		} else {
			p.unmatched.category = categoryText
		}
	}

	// The per-person columns are read before the payer column that they may make a mere label.
	mode := ctx.persons.Mode
	before := len(p.errors)
	values := readPersons(cells, ctx, exponent, &p.errors)
	// A value that could not be read is the row's error; what the others add up to then says nothing more.
	valuesUnreadable := slices.ContainsFunc(p.errors[before:], func(e importIssue) bool {
		return e.Code != contract.CostImportRowCodeNonMemberValue
	})

	personOf := func(field string) *string {
		text := textOf(field)
		if text == "" {
			return nil
		}
		id, known := ctx.names.of(text)
		key := normalizeHeader(text)
		if _, byMap := ctx.names.mapped[key]; byMap && key != "" && !slices.Contains(p.mapped.people, key) {
			p.mapped.people = append(p.mapped.people, key)
		}
		if !known && !slices.ContainsFunc(p.unmatched.people, func(other string) bool {
			if key == "" {
				return other == text
			}
			return normalizeHeader(other) == key
		}) {
			p.unmatched.people = append(p.unmatched.people, text)
		}
		switch {
		case !known:
			fail(field, contract.CostImportRowCodeUnknownPerson, "Nobody of that name", text)
		case id == nil:
			fail(field, contract.CostImportRowCodeUnknownPerson, "Not a member of the household", text)
		}
		return id
	}
	anyPaid := func(v personValue) bool { return v.fine > 0 }
	// When the paid columns say who paid, the payer column is only a label (Splid writes "Anna, Ben" there).
	paidDecides := mode == contract.CostImportPersonModePaidAndShare && slices.ContainsFunc(values.paid, anyPaid)
	var payerOfColumn *string
	if !paidDecides {
		payerOfColumn = personOf("payer")
	}
	recipient := personOf("recipient")
	payer := ctx.paidByUserID
	if paidDecides || textOf("payer") != "" {
		payer = payerOfColumn
	}

	if tagText := textOf("tags"); tagText != "" {
		seen := map[string]bool{}
		for _, raw := range strings.FieldsFunc(tagText, func(r rune) bool { return r == ',' || r == ';' }) {
			name := js.Trim(raw)
			if name == "" || seen[costNameKey(name)] {
				continue
			}
			seen[costNameKey(name)] = true
			if js.Len(name) > contract.CostTagNameMax {
				fail("tags", contract.CostImportRowCodeTagInvalid,
					fmt.Sprintf("A tag name has more than %d characters", contract.CostTagNameMax), name)
			} else {
				p.tags = append(p.tags, name)
			}
		}
		if len(p.tags) > 10 {
			fail("tags", contract.CostImportRowCodeTooManyTags, "An entry takes at most 10 tags", tagText)
		}
	}

	// The columns the hauswart CSV has.
	splitOfColumn := ""
	if text := textOf("split"); text != "" {
		switch hit := splitTexts[normalizeHeader(text)]; hit {
		case "":
			fail("split", contract.CostImportRowCodeInvalidValue, "Not a split", text)
		case contract.CostSplitModeCustom:
			warn("split", contract.CostImportRowCodeSplitNotReproduced,
				"The sheet has no shares for a custom split; the book's split applies", text)
		default:
			splitOfColumn = hit
		}
	}
	expenseCell := cellOf("countsAsExpense")
	countsAsExpense, yesOrNo := booleanOfCell(expenseCell)
	if !yesOrNo {
		fail("countsAsExpense", contract.CostImportRowCodeInvalidValue, "Not yes or no", textOfCell(expenseCell, false))
	}
	deductible := contract.CostDeductibleUnknown
	if text := textOf("deductible"); text != "" {
		switch hit := deductibleTexts[normalizeHeader(text)]; {
		case hit == "":
			fail("deductible", contract.CostImportRowCodeInvalidValue, "Not a tax class", text)
		case hit != contract.CostDeductibleUnknown && !book.TaxRelevant:
			warn("deductible", contract.CostImportRowCodeDeductibleReset,
				"The book is not tax relevant; the tax class stays unknown", text)
		default:
			deductible = hit
		}
	}
	link := func(field, code string, find func(string) string) *string {
		text := textOf(field)
		if text == "" {
			return nil
		}
		id := find(text)
		if id == "" {
			warn(field, code, "No single "+field+" of that name; left out", text)
			return nil
		}
		return &id
	}
	assetID := link("asset", contract.CostImportRowCodeUnknownAsset, ctx.assetOfText)
	roomID := link("room", contract.CostImportRowCodeUnknownRoom, ctx.roomOfText)
	defectID := link("defect", contract.CostImportRowCodeUnknownDefect, ctx.defectOfText)

	var absMinor int64
	if amountMinor != nil {
		absMinor = max(*amountMinor, -*amountMinor)
	}
	var parts map[string]int64
	var payers []money.PersonAmount
	var personErrors []importIssue
	personError := func(code, message string) {
		personErrors = append(personErrors, rowIssue("persons", code, message, ""))
	}
	weighted := func(message string) { warn("persons", contract.CostImportRowCodeSharesAsWeights, message, "") }
	sharing := mode == contract.CostImportPersonModeShare || mode == contract.CostImportPersonModePaidAndShare
	if amountMinor != nil && sharing {
		var result importParts
		switch ctx.persons.ShareUnit {
		case "percent":
			result = partsFromPercents(absMinor, values.share)
		case "weight":
			result = partsFromWeights(absMinor, values.share)
		default:
			result = partsFromAmounts(absMinor, values.share)
		}
		switch result.code {
		case "":
			parts = result.parts
			if result.weighted {
				weighted("The shares did not add up to the cent; the amount was divided in proportion")
			}
		case contract.CostImportRowCodeNoShare:
			personError(result.code, "Nobody has a share")
		default:
			personError(result.code, "The shares do not add up to the amount")
		}
	}
	if amountMinor != nil && mode == contract.CostImportPersonModePaidAndShare {
		switch {
		case slices.ContainsFunc(values.paid, anyPaid):
			result := partsFromAmounts(absMinor, values.paid)
			if result.code != "" {
				personError(contract.CostImportRowCodePaidDoesNotAddUp, "What the people paid does not add up to the amount")
				break
			}
			for _, id := range slices.Sorted(maps.Keys(result.parts)) {
				payers = append(payers, money.PersonAmount{UserID: id, AmountMinor: result.parts[id]})
			}
			if len(payers) == 1 {
				payer = &payers[0].UserID
			}
			if result.weighted {
				weighted("What the people paid did not add up to the cent; the amount was divided in proportion")
			}
		case payer == nil:
			personError(contract.CostImportRowCodePayerUndetermined, "Nobody paid anything in this row and there is no payer")
		}
	}
	if amountMinor != nil && mode == contract.CostImportPersonModeNet {
		id, result := netSplit(absMinor, *amountMinor < 0, values.net, payerOfColumn)
		switch result.code {
		case "":
			parts, payer = result.parts, &id
			if result.weighted {
				weighted("The balance changes did not add up to the cent; the amount was divided in proportion")
			}
		case contract.CostImportRowCodePayerUndetermined:
			personError(result.code,
				"Who paid cannot be told from the balance changes (nobody or several gained); map a payer column")
		default:
			personError(result.code, "The balance changes do not add up to the amount")
		}
	}

	// Is it a payment between two people?
	var from, to string
	transfer := func(a, b string) { from, to = a, b }
	switch mode {
	case contract.CostImportPersonModePaidAndShare:
		paidBy := slices.DeleteFunc(slices.Clone(values.paid), func(v personValue) bool { return v.fine <= 0 })
		bearers := slices.DeleteFunc(slices.Clone(values.share), func(v personValue) bool { return v.fine <= 0 })
		if len(paidBy) == 1 && len(bearers) == 1 && paidBy[0].userID != bearers[0].userID {
			transfer(paidBy[0].userID, bearers[0].userID)
		}
	case contract.CostImportPersonModeNet:
		// A payment moves the whole amount: the one who gained gained all of it, the one who lost lost all of it (an
		// expense split between two has a gainer and a loser too, but by less than the amount).
		var gainers, losers []personValue
		for _, v := range values.net {
			if v.fine > 0 {
				gainers = append(gainers, v)
			} else if v.fine < 0 {
				losers = append(losers, v)
			}
		}
		if len(gainers) == 1 && len(losers) == 1 {
			gain, loss := gainers[0].fine, losers[0].fine
			if max(gain+loss, -gain-loss) <= importFine &&
				(amountMinor == nil || max(gain-absMinor*importFine, absMinor*importFine-gain) <= importFine) {
				transfer(gainers[0].userID, losers[0].userID)
			}
		}
	case contract.CostImportPersonModeShare:
		if payer != nil && len(parts) == 1 {
			for id := range parts {
				if id != *payer {
					transfer(*payer, id)
				}
			}
		}
	default:
		if payer != nil && recipient != nil && *recipient != *payer {
			transfer(*payer, *recipient)
		}
	}
	isTransfer := from != ""
	looksLikePayment := false
	kind := textOf("kind")
	switch {
	case p.override == contract.CostImportRowActionPayment:
		p.isPayment = true
	case p.override == contract.CostImportRowActionEntry:
	case kind != "":
		p.isPayment = slices.Contains(paymentWords, normalizeHeader(kind))
	case paymentCategory:
		p.isPayment = true
	case isTransfer && title != "" && slices.Contains(paymentWords, normalizeHeader(title)):
		p.isPayment = true
	case isTransfer:
		looksLikePayment = true
	}

	p.summary = contract.CostImportResultRowSummary{
		Date: date, Title: filled(new(cmp.Or(title, payee))), AmountMinor: amountMinor, Currency: &currency,
	}

	if p.isPayment {
		p.errors = slices.DeleteFunc(p.errors, func(e importIssue) bool {
			return e.Field != nil && slices.Contains(notForPayments, *e.Field)
		})
		if !isTransfer {
			field := "persons"
			if mode == contract.CostImportPersonModeNone {
				field = "recipient"
			}
			fail(field, contract.CostImportRowCodePaymentParties,
				"A payment needs exactly one person who paid and one other who received it", "")
		}
		if len(p.errors) > 0 || date == nil || amountMinor == nil {
			return p
		}
		note := filled(new(js.Trim(js.Cut(cmp.Or(title, notes), contract.SettlementNoteMax))))
		p.payment = &importPayment{
			request: contract.CreateSettlementRequest{
				BookID: schema.Some(book.ID), FromUserID: &from, ToUserID: &to, AmountMinor: absMinor, Currency: &currency,
				Date: date, Note: schema.Maybe(note), IdempotencyKey: new(ctx.keyOf(rowNumber, "p")),
			},
			display: contract.CostImportResultRowPayment{
				BookID: book.ID, Date: *date, FromUserID: from, ToUserID: to, AmountMinor: absMinor, Currency: currency, Note: note,
			},
		}
		return p
	}

	// An entry, or one per payer.
	if !valuesUnreadable {
		p.errors = append(p.errors, personErrors...)
	}
	if looksLikePayment {
		warn("", contract.CostImportRowCodeLooksLikePayment,
			"One person paid what one other person bears: a payment between the two? It is booked as an entry", "")
	}
	if title == "" {
		if payee != "" {
			title = js.Trim(js.Cut(payee, contract.CostTitleMax))
			warn("title", contract.CostImportRowCodeTitleFromPayee, "The title is empty; the payee is used", "")
		} else {
			fail("title", contract.CostImportRowCodeMissingValue, "The title is missing", "")
		}
	}
	if len(payers) > 1 {
		warn("payer", contract.CostImportRowCodeSeveralPayers,
			strconv.Itoa(len(payers))+" people paid: one entry is booked per payer, each with its part of the shares", "")
	}
	if len(p.errors) > 0 || date == nil || amountMinor == nil || title == "" {
		return p
	}

	splitMode := ""
	if parts == nil {
		splitMode = cmp.Or(splitOfColumn, or(ctx.splitMode, book.DefaultSplitMode))
		// A sheet without a payer column books every entry without one (the preview's `defaults` says so once); a row
		// whose payer cell is empty in a column that has payers is worth a word.
		if _, mapped := ctx.columns["payer"]; mapped && splitMode != contract.CostSplitModeNone && payer == nil {
			warn("payer", contract.CostImportRowCodePayerMissing,
				"Nobody paid: the entry counts in no balance until a payer is named", "")
		}
	}

	sign := int64(1)
	if *amountMinor < 0 {
		sign = -1
	}
	type planned struct {
		amount int64
		payer  *string
		parts  map[string]int64
	}
	plans := []planned{{*amountMinor, payer, parts}}
	if len(payers) > 1 && parts != nil {
		plans = plans[:0]
		for _, own := range splitAmongPayers(payers, parts) {
			plans = append(plans, planned{sign * own.amountMinor, &own.userID, own.parts})
		}
	}
	for j, plan := range plans {
		request := contract.CreateCostRequest{
			BookID: &book.ID, Date: date, Title: title, AmountMinor: plan.amount, Currency: &currency, Category: category,
			Payee: schema.Maybe(filled(&payee)), Notes: schema.Maybe(filled(&notes)), PaidByUserID: schema.Maybe(plan.payer),
			CountsAsExpense: countsAsExpense, Deductible: deductible, AssetID: schema.Maybe(assetID),
			RoomID: schema.Maybe(roomID), DefectID: schema.Maybe(defectID),
			IdempotencyKey: new(ctx.keyOf(rowNumber, "e"+strconv.Itoa(j))),
		}
		display := contract.CostImportResultRowEntry{
			BookID: book.ID, Date: *date, Title: title, AmountMinor: plan.amount, Currency: currency, Category: category,
			Payee: filled(&payee), Notes: filled(&notes), PaidByUserID: plan.payer,
			CountsAsExpense: or(countsAsExpense, contract.CostCategoryCountsAsExpense[category]),
			Deductible:      deductible, Tags: p.tags, AssetID: assetID, RoomID: roomID, DefectID: defectID,
			Parts: []contract.CostImportResultRowEntryPart{},
		}
		mode := splitMode
		if plan.parts != nil {
			split := splitForParts(max(plan.amount, -plan.amount), plan.parts, ctx.people)
			mode = split.mode
			if split.participants != nil {
				request.ParticipantIDs, display.ParticipantIDs = split.participants, &split.participants
			}
			if split.amounts != nil {
				shown := []contract.CostImportResultRowEntryShareAmount{}
				for _, a := range split.amounts {
					request.ShareAmounts = append(request.ShareAmounts, contract.CostShareAmountInput{UserID: &a.UserID, AmountMinor: a.AmountMinor})
					shown = append(shown, contract.CostImportResultRowEntryShareAmount{UserID: a.UserID, AmountMinor: a.AmountMinor})
				}
				display.ShareAmounts = &shown
			}
			for _, id := range slices.Sorted(maps.Keys(plan.parts)) {
				display.Parts = append(display.Parts, contract.CostImportResultRowEntryPart{UserID: id, AmountMinor: sign * plan.parts[id]})
			}
		} else {
			for _, part := range money.AmountsFor(plan.amount, money.SharesFor(mode, ctx.people)) {
				display.Parts = append(display.Parts, contract.CostImportResultRowEntryPart{UserID: part.UserID, AmountMinor: part.AmountMinor})
			}
		}
		request.SplitMode, display.SplitMode = &mode, mode
		// The request is built within the limits of the schema of POST /costs but for this one: a split names at most 20.
		for _, list := range []struct {
			field string
			n     int
		}{{"shareAmounts", len(request.ShareAmounts)}, {"participantIds", len(request.ParticipantIDs)}} {
			if list.n > 20 {
				fail("", contract.CostImportRowCodeInvalidValue, list.field+": Too big: expected array to have <=20 items", "")
				p.entries = []importEntry{}
				return p
			}
		}
		p.entries = append(p.entries, importEntry{request, display})
	}
	return p
}
