package core

import (
	"regexp"
	"slices"
	"strings"
	"sync"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/sheet"
)

// importMatchChars is the longest text that is ever compared with a header, a category, a name or a word; longer text
// matches nothing.
const importMatchChars = 256

// normalizeHeader is text as it is compared: composed, lower case, single spaces, no trailing colon or asterisk. Text
// longer than importMatchChars is "".
func normalizeHeader(text string) string {
	if js.Len(text) > importMatchChars {
		return ""
	}
	return strings.TrimRight(strings.Join(strings.FieldsFunc(strings.ToLower(norm.NFC.String(text)), isJSSpace), " "), ":* ")
}

// withoutParens drops every parenthesized part: "Betrag (CHF)" is "betrag".
func withoutParens(header string) string {
	var out strings.Builder
	depth := 0
	for _, r := range header {
		switch {
		case r == '(':
			depth++
		case r == ')' && depth > 0:
			depth--
		case depth == 0:
			out.WriteRune(r)
		}
	}
	return normalizeHeader(out.String())
}

// The header texts of each field, in German and English. The hauswart CSV's own names are recognised as a whole.
var importAliases = map[string][]string{
	contract.CostImportFieldDate: {"datum", "date", "buchungsdatum", "belegdatum", "rechnungsdatum", "kaufdatum", "valuta",
		"valutadatum", "transaction date", "booking date", "wann", "when"},
	contract.CostImportFieldCreatedOn: {"erstellt am", "erstellt", "created on", "created at", "created"},
	contract.CostImportFieldTitle: {"titel", "title", "beschreibung", "description", "text", "bezeichnung", "verwendungszweck",
		"betreff", "buchungstext", "was", "what", "zweck", "posten", "artikel", "item", "expense", "ausgabe", "subject"},
	contract.CostImportFieldAmount: {"betrag", "amount", "cost", "costs", "kosten", "summe", "preis", "price", "wert", "value",
		"total", "betrag chf", "betrag eur"},
	contract.CostImportFieldCurrency: {"währung", "waehrung", "currency", "curr", "ccy", "devise"},
	contract.CostImportFieldCategory: {"kategorie", "category", "rubrik", "kostenart", "art"},
	contract.CostImportFieldPayee: {"payee", "händler", "haendler", "geschäft", "laden", "shop", "store", "merchant",
		"lieferant", "vendor", "firma", "zahlungsempfänger", "wo", "where"},
	contract.CostImportFieldNotes: {"notiz", "notizen", "bemerkung", "bemerkungen", "kommentar", "kommentare", "anmerkung",
		"notes", "note", "comment", "comments", "memo", "details"},
	contract.CostImportFieldPayer: {"bezahlt von", "von", "paid by", "paid_by", "payer", "zahler", "bezahlt durch",
		"wer hat bezahlt", "who paid", "wer", "by"},
	contract.CostImportFieldRecipient:       {"an", "to", "paid to", "bezahlt an", "recipient", "receiver"},
	contract.CostImportFieldBook:            {"buch", "kostenbuch", "book", "ledger", "gruppe", "group"},
	contract.CostImportFieldTags:            {"tags", "schlagwörter", "schlagworte", "labels", "label", "stichwörter"},
	contract.CostImportFieldKind:            {"typ", "type", "kind", "transaktionstyp", "buchungsart"},
	contract.CostImportFieldSplit:           {"split", "aufteilung", "teilung"},
	contract.CostImportFieldCountsAsExpense: {"counts_as_expense", "ist ausgabe"},
	contract.CostImportFieldDeductible:      {"deductible", "abzugsfähig", "steuerklasse"},
	contract.CostImportFieldAsset:           {"asset", "gerät", "geraet", "device"},
	contract.CostImportFieldRoom:            {"room", "raum", "zimmer"},
	contract.CostImportFieldDefect:          {"defect", "mangel"},
}

var importAliasFields = func() map[string]string {
	out := map[string]string{}
	for field, aliases := range importAliases {
		for _, alias := range aliases {
			out[alias] = field
		}
	}
	return out
}()

// fieldOfHeader is the field a header names by itself, "" for none.
func fieldOfHeader(header string) string {
	h := normalizeHeader(header)
	if h == "" {
		return ""
	}
	if field, ok := importAliasFields[h]; ok {
		return field
	}
	return importAliasFields[withoutParens(h)]
}

var (
	paidPrefix  = regexp.MustCompile(`^(?:paid by|bezahlt von|gezahlt von)\s+(.+)$`)
	sharePrefix = regexp.MustCompile(`^(?:paid for|bezahlt für|gezahlt für|share of|anteil von|anteil)\s+(.+)$`)
	paidSuffix  = regexp.MustCompile(`^(.+?)\s*[(:-]?\s*(?:paid|bezahlt|gezahlt|hat bezahlt)\)?$`)
	shareSuffix = regexp.MustCompile(`^(.+?)\s*[(:-]?\s*(?:share|anteil|owed|schuldet)\)?$`)
	paidLabels  = []string{"paid", "bezahlt", "gezahlt", "hat bezahlt"}
	shareLabels = []string{"share", "anteil", "owed", "schuldet"}
)

// headerPerson is what a header says about a person's column: the role, and the name when it carries one.
type headerPerson struct{ role, name string }

func personOfHeader(header string) (headerPerson, bool) {
	h := normalizeHeader(header)
	paid, share := contract.CostImportPersonRolePaid, contract.CostImportPersonRoleShare
	switch {
	case h == "":
		return headerPerson{}, false
	case slices.Contains(paidLabels, h):
		return headerPerson{role: paid}, true
	case slices.Contains(shareLabels, h):
		return headerPerson{role: share}, true
	}
	if m := paidPrefix.FindStringSubmatch(h); m != nil {
		return headerPerson{paid, js.Trim(m[1])}, true
	}
	if m := sharePrefix.FindStringSubmatch(h); m != nil {
		return headerPerson{share, js.Trim(m[1])}, true
	}
	if m := paidSuffix.FindStringSubmatch(h); m != nil {
		return headerPerson{paid, js.Trim(m[1])}, true
	}
	if m := shareSuffix.FindStringSubmatch(h); m != nil {
		return headerPerson{share, js.Trim(m[1])}, true
	}
	return headerPerson{}, false
}

var (
	splitwiseBases = [][]string{
		{"date", "description", "category", "cost", "currency"},
		{"datum", "beschreibung", "kategorie", "kosten", "währung"},
		{"datum", "beschreibung", "kategorie", "betrag", "währung"},
	}
	splidBases = [][]string{
		{"titel", "betrag", "währung", "von", "datum"},
		{"title", "amount", "currency", "by", "date"},
		{"title", "amount", "currency", "paid by", "date"},
	}
)

// ownCSV says whether normalized headers start with the columns of the hauswart export.
func ownCSV(normalized []string) bool {
	return len(normalized) >= 16 && slices.Equal(normalized[:16], costCsvColumns[:16])
}

func splitwiseHeader(normalized []string) bool {
	return slices.ContainsFunc(splitwiseBases, func(base []string) bool {
		return len(normalized) >= len(base) && slices.Equal(normalized[:len(base)], base)
	})
}

// headerText is the text of a header cell; anything that is not text reads as its value.
func headerText(cell sheet.Cell) string {
	switch cell.Kind {
	case sheet.Text:
		return js.Trim(cell.Text)
	case sheet.Number:
		return js.String(cell.Num)
	case sheet.Bool:
		return textOfCell(cell, false)
	}
	return ""
}

func cellAt(cells []sheet.Cell, i int) sheet.Cell {
	if i >= 0 && i < len(cells) {
		return cells[i]
	}
	return sheet.Cell{}
}

func headersOf(cells []sheet.Cell, width int) []string {
	out := make([]string, width)
	for i := range out {
		out[i] = headerText(cellAt(cells, i))
	}
	return out
}

type importMember struct {
	ID    string
	Names []string
}

// memberIndex is the members by their normalized names, "" for a name two of them share.
func memberIndex(members []importMember) map[string]string {
	index := map[string]string{}
	for _, m := range members {
		keys := []string{}
		for _, name := range m.Names {
			if key := normalizeHeader(name); key != "" && !slices.Contains(keys, key) {
				keys = append(keys, key)
			}
		}
		for _, key := range keys {
			if _, taken := index[key]; taken {
				index[key] = ""
			} else {
				index[key] = m.ID
			}
		}
	}
	return index
}

// memberNames resolves the names of a sheet: the request's map first, then the members' display and user names.
type memberNames struct {
	members map[string]string
	// mapped holds nil for a name the request maps to nobody.
	mapped map[string]*string
}

// of is the member a name stands for; false when there is none or several. A nil id with true is a name mapped to
// nobody.
func (n memberNames) of(name string) (*string, bool) {
	key := normalizeHeader(name)
	if key == "" {
		return nil, false
	}
	if id, ok := n.mapped[key]; ok {
		return id, true
	}
	if id := n.members[key]; id != "" {
		return &id, true
	}
	return nil, false
}

// headerScore is how well a row reads as a header: one point per field its texts name, more for a known export.
func headerScore(headers []string) int {
	normalized := mapSlice(headers, normalizeHeader)
	switch {
	case ownCSV(normalized):
		return 1000
	case splitwiseHeader(normalized):
		return 500
	}
	fields, persons := map[string]bool{}, 0
	for _, h := range headers {
		if field := fieldOfHeader(h); field != "" {
			fields[field] = true
		} else if person, _ := personOfHeader(h); person.name != "" {
			persons++
		}
	}
	if !fields[contract.CostImportFieldAmount] && persons == 0 {
		return 0
	}
	return len(fields)*10 + persons
}

// findHeaderRow is the row among the first of the sheet whose texts name the most fields and that names an amount (or
// per-person amounts); false when no row does.
func findHeaderRow(rows []sheet.Row, width int) (int, bool) {
	best, bestScore := 0, 0
	for _, row := range rows {
		if row.Index >= contract.CostImportHeaderScanRows {
			break
		}
		if score := headerScore(headersOf(row.Cells, width)); score >= 20 && score > bestScore {
			best, bestScore = row.Index, score
		}
	}
	return best, bestScore > 0
}

// isRoleLabelRow says whether every value of a row is a bare "paid" or "share" label: the second line of a header.
func isRoleLabelRow(cells []sheet.Cell) bool {
	labels := 0
	for _, cell := range cells {
		text := headerText(cell)
		if text == "" {
			continue
		}
		h := normalizeHeader(text)
		if !slices.Contains(paidLabels, h) && !slices.Contains(shareLabels, h) {
			return false
		}
		labels++
	}
	return labels > 0
}

// carried is the names carried right across empty cells, as a merged cell over a person's two columns reads.
func carried(headers []string) []string {
	out := make([]string, len(headers))
	last := ""
	for i, h := range headers {
		if h != "" {
			last = h
		}
		out[i] = last
	}
	return out
}

// importColumns are the column of each field that has one.
type importColumns map[string]int

type importProposal struct {
	layout  string
	columns importColumns
	persons contract.CostImportPersonsInput
}

// proposeMapping is what the server proposes for a sheet: the layout it recognises and the column of every field. above
// is the row over the header (names over a two-line header), below the row under it when it is such a second line.
func proposeMapping(headers, above, below []string, names memberNames) importProposal {
	normalized := mapSlice(headers, normalizeHeader)
	columns := importColumns{}
	out := importProposal{columns: columns, persons: contract.CostImportPersonsInput{
		Mode: contract.CostImportPersonModeNone, ShareUnit: "amount", Columns: []contract.CostImportPersonColumn{},
	}}
	persons := func(column int, role string, userID *string) {
		out.persons.Columns = append(out.persons.Columns, contract.CostImportPersonColumn{
			Column: int64(column), Role: role, UserID: userID,
		})
	}
	userOf := func(name string) *string {
		id, _ := names.of(name)
		return id
	}

	if ownCSV(normalized) {
		for field, name := range map[string]string{
			"date": "date", "title": "title", "amount": "amount", "currency": "currency", "category": "category", "payee": "payee",
			"payer": "paid_by", "split": "split", "countsAsExpense": "counts_as_expense", "deductible": "deductible",
			"asset": "asset", "room": "room", "defect": "defect", "notes": "notes", "book": "book", "tags": "tags",
		} {
			if i := slices.Index(normalized, name); i >= 0 {
				columns[field] = i
			}
		}
		out.layout = contract.CostImportLayoutHauswartCSV
		return out
	}

	if splitwiseHeader(normalized) {
		columns["date"], columns["title"], columns["category"], columns["amount"], columns["currency"] = 0, 1, 2, 3, 4
		for c := 5; c < len(headers); c++ {
			if headers[c] != "" {
				persons(c, contract.CostImportPersonRoleNet, userOf(headers[c]))
			}
		}
		out.layout, out.persons.Mode = contract.CostImportLayoutSplitwise, contract.CostImportPersonModeNet
		return out
	}

	// Every other sheet: fields by their aliases, the first column wins.
	used := map[int]bool{}
	for c, h := range headers {
		if field := fieldOfHeader(h); field != "" {
			if _, taken := columns[field]; !taken {
				columns[field], used[c] = c, true
			}
		}
	}
	splid := slices.ContainsFunc(splidBases, func(base []string) bool {
		return !slices.ContainsFunc(base, func(name string) bool { return !slices.Contains(normalized, name) })
	})
	lastBase := -1
	if splid {
		for c := range normalized {
			if used[c] {
				lastBase = max(lastBase, c)
			}
		}
	}

	var namesAbove []string
	if above != nil {
		namesAbove = carried(above)
	}
	namesHere := carried(headers)
	at := func(list []string, i int) string {
		if i < len(list) {
			return list[i]
		}
		return ""
	}
	tricount := false
	for c, header := range headers {
		if used[c] {
			continue
		}
		// Names over bare "paid" / "share" labels in the row below; a merged name cell leaves the second column of a
		// person's pair without a header of its own, so the name is carried right.
		if below != nil {
			if label, ok := personOfHeader(at(below, c)); ok && label.name == "" {
				if name := namesHere[c]; name != "" {
					persons(c, label.role, userOf(name))
				}
				continue
			}
		}
		if header == "" {
			continue
		}
		person, ok := personOfHeader(header)
		if !ok {
			continue
		}
		if person.name == "" {
			if name := at(namesAbove, c); name != "" {
				persons(c, person.role, userOf(name))
			}
			continue
		}
		strong := paidPrefix.MatchString(normalized[c]) || sharePrefix.MatchString(normalized[c])
		userID, known := names.of(person.name)
		// "Anna bezahlt" names a person only when Anna is somebody; "Paid by Anna" (Tricount) always does.
		if !strong && !splid && !known {
			continue
		}
		tricount = tricount || strong
		persons(c, person.role, userID)
	}

	if len(out.persons.Columns) == 0 && splid {
		// Splid's own sheet: two columns per member after its base columns, paid then share, the member's name on the
		// first of the two.
		for c := lastBase + 1; c+1 < len(headers) && headers[c] != ""; c += 2 {
			persons(c, contract.CostImportPersonRolePaid, userOf(headers[c]))
			persons(c+1, contract.CostImportPersonRoleShare, userOf(headers[c]))
		}
	}

	switch {
	case tricount:
		out.layout = contract.CostImportLayoutTricount
	case splid:
		out.layout = contract.CostImportLayoutSplid
	default:
		out.layout = contract.CostImportLayoutGeneric
	}
	if len(out.persons.Columns) > 0 {
		out.persons.Mode = contract.CostImportPersonModeShare
		if slices.ContainsFunc(out.persons.Columns, func(p contract.CostImportPersonColumn) bool {
			return p.Role == contract.CostImportPersonRolePaid
		}) {
			out.persons.Mode = contract.CostImportPersonModePaidAndShare
		}
		return out
	}

	// A plain sheet: columns named after household members hold their share.
	for c, h := range headers {
		if used[c] || h == "" {
			continue
		}
		if id := userOf(h); id != nil && *id != "" {
			persons(c, contract.CostImportPersonRoleShare, id)
		}
	}
	if len(out.persons.Columns) > 0 {
		out.persons.Mode = contract.CostImportPersonModeShare
	}
	return out
}

// columnLetter is `A`, `B`, ... `Z`, `AA`.
func columnLetter(index int) string {
	out := ""
	for n := index + 1; n > 0; n = (n - 1) / 26 {
		out = string(rune('A'+(n-1)%26)) + out
	}
	return out
}

// The words other sheets use for the categories, German and English, Splitwise's categories among them.
var categoryAliases = map[string][]string{
	contract.CostCategoryRepair: {"reparatur", "reparaturen", "repairs"},
	contract.CostCategoryUtilities: {"strom", "heizung", "wasser", "internet", "telefon", "electricity", "heat/gas", "water",
		"trash", "tv/phone/internet"},
	contract.CostCategoryFuel:      {"benzin", "diesel", "tanken", "treibstoff", "gas/fuel", "petrol"},
	contract.CostCategoryTaxesFees: {"steuern", "gebühren", "taxes", "fees"},
	contract.CostCategoryGroceries: {"einkauf", "einkäufe", "supermarkt"},
	contract.CostCategoryDining:    {"restaurant", "restaurants", "take-away", "takeaway", "dining out"},
	contract.CostCategoryHousehold: {"haushalt", "putzmittel", "household supplies", "cleaning"},
	contract.CostCategoryLeisure: {"freizeit", "kino", "sport", "ausgang", "movies", "music", "sports", "games",
		"entertainment"},
	contract.CostCategoryTravel: {"reise", "ferien", "urlaub", "hotel", "flug", "plane", "vacation"},
	contract.CostCategoryHealth: {"arzt", "apotheke", "medical expenses"},
	contract.CostCategoryGifts:  {"geschenk", "gift"},
	contract.CostCategoryTransport: {"öv", "bahn", "zug", "bus", "taxi", "parkieren", "parken", "velo", "bus/train", "parking",
		"bicycle"},
	contract.CostCategorySubscriptions: {"abo", "abos", "abonnement", "subscription"},
	contract.CostCategoryPurchase:      {"möbel", "elektronik", "furniture", "electronics"},
	contract.CostCategoryOther:         {"sonstiges", "diverses"},
}

// categoryTexts are the aliases, the app's labels in both languages and the category values themselves.
var categoryTexts = sync.OnceValue(func() map[string]string {
	out := map[string]string{}
	for category, aliases := range categoryAliases {
		for _, alias := range aliases {
			out[alias] = category
		}
	}
	for _, category := range contract.CostCategories {
		for _, locale := range []string{"en", "de"} {
			out[normalizeHeader(i18n.T(locale, "cost_category_"+category))] = category
		}
		out[category] = category
	}
	return out
})

// The words of a payment between two people where a category is expected (Splitwise files payments as "Payment").
var paymentCategories = []string{"payment", "zahlung"}

// categoryOfText is the category a text stands for: the request's own map first, "" when nothing matches.
func categoryOfText(text string, categoryMap map[string]string) string {
	key := normalizeHeader(text)
	if category, ok := categoryMap[key]; ok {
		return category
	}
	return categoryTexts()[key]
}
