package core

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
	"github.com/orellbuehler/hauswart/internal/sheet"
)

var importRefusals = map[string]string{
	contract.CostImportErrorCodeEmpty:           "The file is empty",
	contract.CostImportErrorCodeTooLarge:        "The file is too large",
	contract.CostImportErrorCodeUnsupportedType: "This file type is not supported; send an Excel workbook (.xlsx, .xls) or a CSV file",
	contract.CostImportErrorCodeEncrypted:       "The workbook is protected by a password; save it without one",
	contract.CostImportErrorCodeUnreadable:      "The file is damaged or cannot be read",
	contract.CostImportErrorCodeTimeout:         "Reading the file took too long",
	contract.CostImportErrorCodeBusy:            "The importer is busy, try again in a moment",
	contract.CostImportErrorCodeTooManyRows:     "The sheet has too many rows",
	contract.CostImportErrorCodeTooManyColumns:  "The sheet has values in too many columns",
	contract.CostImportErrorCodeNoHeaderRow:     "No header row was found; name the header row",
	contract.CostImportErrorCodeUnknownSheet:    "The workbook has no sheet of that name",
	contract.CostImportErrorCodeMappingInvalid:  "The mapping is not valid",
	contract.CostImportErrorCodeInvalidRows:     "Some rows have errors; fix them or skip the invalid rows",
}

// importRefusal is why a file or an import request was refused: `details.code` says which; an empty message is the
// code's own.
func importRefusal(code string, details map[string]any, message string) *app.Error {
	status, answer := http.StatusBadRequest, contract.ErrorCodeInvalidRequest
	switch code {
	case contract.CostImportErrorCodeTooLarge:
		status = http.StatusRequestEntityTooLarge
	case contract.CostImportErrorCodeUnsupportedType:
		status = http.StatusUnsupportedMediaType
	case contract.CostImportErrorCodeBusy:
		status, answer = http.StatusServiceUnavailable, contract.ErrorCodeInternal
	}
	all := maps.Clone(details)
	if all == nil {
		all = map[string]any{}
	}
	all["code"] = code
	return app.NewError(answer, cmp.Or(message, importRefusals[code])).WithStatus(status).With(all)
}

func invalidMapping(field, message string) *app.Error {
	return importRefusal(contract.CostImportErrorCodeMappingInvalid, map[string]any{"field": field}, message)
}

// ImportCosts is POST /costs/import: it reads a spreadsheet (xlsx, xls or CSV) in a parser process of its own, proposes
// a mapping or applies the request's, and answers what would be booked row by row. With dryRun false it books every row
// that is to be booked, all or nothing, and refuses while rows have errors unless skipInvalid.
func ImportCosts(ctx context.Context, c *app.Ctx, in contract.CostImportRequest) (out contract.CostImportResult, err error) {
	if len(in.File.Bytes) > contract.CostImportMaxFileBytes {
		return out, importRefusal(contract.CostImportErrorCodeTooLarge, map[string]any{"limit": contract.CostImportTooLargeLimitFile}, "")
	}
	options := in.Options
	if options == nil {
		defaults, _, err := schema.ParseInto[contract.CostImportOptions](contract.CostImportOptionsSchema, schema.NewObj())
		if err != nil {
			return out, err
		}
		options = &defaults
	}
	parsed, err := sheet.Parse(ctx, in.File.Bytes, options.Sheet, c.User.ID)
	if refused, ok := errors.AsType[*sheet.Error](err); ok {
		return out, importRefusal(refused.Code, refused.Details, "")
	}
	if err != nil {
		return out, err
	}
	sum := sha256.Sum256(in.File.Bytes)
	file := importedFile{sha: hex.EncodeToString(sum[:]), bytes: int64(len(in.File.Bytes))}
	build := func() (err error) {
		out, err = buildImport(c, parsed, file, *options)
		return err
	}
	if options.DryRun {
		return out, build()
	}
	// What a row is compared with must not change before it is booked.
	return out, c.Tx(build)
}

// importKey is the idempotency key of a part of a row: the file, the sheet and the row decide it, the mapping does not.
func importKey(fileSha, sheetName string, row int64, part string) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "%s\n%s\n%d\n%s", fileSha, sheetName, row, part))
	return "imp1." + base64.RawURLEncoding.EncodeToString(sum[:])
}

type importedFile struct {
	sha   string
	bytes int64
}

type importHousehold struct {
	currency string
	people   []money.Person
	members  []importMember
	isMember map[string]bool
	// books are those an import may go into: a group book is not offered, as if it were not there.
	books  []importBook
	groups map[string]bool
}

func loadImportHousehold(c *app.Ctx) (h importHousehold, err error) {
	household, err := GetHousehold(c)
	if err != nil {
		return h, err
	}
	users, err := db.Query[struct {
		ID                    string
		Username, DisplayName *string
		OwnershipBPS          int64
	}](c.DB, "SELECT id, username, display_name, ownership_bps FROM users ORDER BY id")
	if err != nil {
		return h, err
	}
	h.currency, h.isMember = household.Currency, map[string]bool{}
	for _, u := range users {
		member := importMember{ID: u.ID}
		for _, name := range []*string{u.DisplayName, u.Username} {
			if filled(name) != nil {
				member.Names = append(member.Names, *name)
			}
		}
		h.people = append(h.people, money.Person{ID: u.ID, OwnershipBPS: u.OwnershipBPS})
		h.members = append(h.members, member)
		h.isMember[u.ID] = true
	}
	if h.groups, err = groupBookIDs(c); err != nil {
		return h, err
	}
	books, err := db.List[row.CostBook](c.DB, "")
	for _, b := range books {
		if !h.groups[b.ID] {
			h.books = append(h.books, importBook{ID: b.ID, Name: b.Name, Slug: b.Slug, Archived: b.ArchivedAt != nil,
				TaxRelevant: b.TaxRelevant, DefaultSplitMode: b.DefaultSplitMode})
		}
	}
	return h, err
}

// importMaps are the request's maps by normalized text. The later of two entries with the same key wins, and the texts
// keep what the request wrote, for the answer's `mapped`.
type importMaps struct {
	people                            map[string]*string
	books                             map[string]importBook
	categories                        map[string]string
	personText, bookText, categoryKey map[string]string
}

func readImportMaps(options contract.CostImportOptions, h importHousehold, booksByID map[string]importBook) (importMaps, error) {
	m := importMaps{people: map[string]*string{}, books: map[string]importBook{}, categories: map[string]string{},
		personText: map[string]string{}, bookText: map[string]string{}, categoryKey: map[string]string{}}
	for i, entry := range options.PersonMap {
		if entry.UserID != nil && !h.isMember[*entry.UserID] {
			return m, invalidMapping(fmt.Sprintf("personMap.%d.userId", i), "Not a member of the household")
		}
		key := normalizeHeader(entry.Text)
		m.people[key], m.personText[key] = entry.UserID, entry.Text
	}
	for i, entry := range options.BookMap {
		book, ok := booksByID[entry.BookID]
		if !ok {
			return m, invalidMapping(fmt.Sprintf("bookMap.%d.bookId", i), "No such cost book")
		}
		key := normalizeHeader(entry.Text)
		m.books[key], m.bookText[key] = book, entry.Text
	}
	for _, entry := range options.CategoryMap {
		key := normalizeHeader(entry.Text)
		m.categories[key], m.categoryKey[key] = entry.Category, entry.Text
	}
	return m, nil
}

// importDefaultBook is the book of the rows that name none.
func importDefaultBook(c *app.Ctx, h importHousehold, booksByID map[string]importBook, requested *string) (importBook, error) {
	const field = "defaults.bookId"
	if requested != nil {
		book, ok := booksByID[*requested]
		switch {
		case !ok && h.groups[*requested]:
			return book, invalidMapping(field, "A cost book with people outside the household takes no import")
		case !ok:
			return book, invalidMapping(field, "No such cost book")
		case book.Archived:
			return book, invalidMapping(field, "The cost book is archived")
		}
		return book, nil
	}
	fallback, err := defaultCostBook(c)
	if err != nil {
		return importBook{}, err
	}
	book, ok := booksByID[fallback.ID]
	if !ok {
		return book, invalidMapping(field, "The default cost book is not available for the import: choose another book")
	}
	return book, nil
}

// mergeColumns lays the columns a request names over the proposed ones; null unmaps a field.
func mergeColumns(proposal importColumns, requested *contract.CostImportColumnsInput) (importColumns, error) {
	columns := maps.Clone(proposal)
	if requested == nil {
		return columns, nil
	}
	raw, err := json.Marshal(requested)
	if err != nil {
		return nil, err
	}
	var named map[string]*int
	if err := json.Unmarshal(raw, &named); err != nil {
		return nil, err
	}
	for field, column := range named {
		if column == nil {
			delete(columns, field)
		} else {
			columns[field] = *column
		}
	}
	return columns, nil
}

var importPersonRoles = map[string][]string{
	contract.CostImportPersonModeNone:         {},
	contract.CostImportPersonModeShare:        {contract.CostImportPersonRoleShare},
	contract.CostImportPersonModePaidAndShare: {contract.CostImportPersonRolePaid, contract.CostImportPersonRoleShare},
	contract.CostImportPersonModeNet:          {contract.CostImportPersonRoleNet},
}

// resolvePersons checks the per-person columns of the mapping, the request's or else the proposed ones.
func resolvePersons(persons contract.CostImportPersonsInput, columns importColumns, isMember map[string]bool) (contract.CostImportPersonsInput, error) {
	invalid := func(message string) (contract.CostImportPersonsInput, error) {
		return persons, invalidMapping("mapping.persons.columns", message)
	}
	used := map[int64]bool{}
	for _, column := range columns {
		used[int64(column)] = true
	}
	seen := map[int64]bool{}
	for _, column := range persons.Columns {
		switch {
		case !slices.Contains(importPersonRoles[persons.Mode], column.Role):
			return invalid("A " + column.Role + " column does not belong to the mode " + persons.Mode)
		case seen[column.Column]:
			return invalid("A column is listed twice")
		case used[column.Column]:
			return invalid("A person's column is also mapped to a field")
		case column.UserID != nil && !isMember[*column.UserID]:
			return invalid("A person's column names somebody who is not a member")
		}
		seen[column.Column] = true
	}
	if persons.Mode != contract.CostImportPersonModeNone && len(persons.Columns) == 0 {
		return invalid("The mode needs per-person columns")
	}
	return persons, nil
}

// Rows at the end of a sheet with one of these words as their title are totals.
var footerWords = []string{"total", "totals", "total balance", "summe", "gesamt", "gesamtsumme", "gesamtsaldo", "saldo",
	"balance", "sum"}

// totalWordOf is the total word a row is titled with: in the title cell, or in its first text cell where no column is
// the title (a payee called "Total" is no total line); "" when there is none.
func totalWordOf(cells []sheet.Cell, columns importColumns) string {
	var cell sheet.Cell
	if title, mapped := columns["title"]; mapped {
		cell = cellAt(cells, title)
	} else if i := slices.IndexFunc(cells, func(c sheet.Cell) bool { return c.Kind == sheet.Text }); i >= 0 {
		cell = cells[i]
	}
	if cell.Kind == sheet.Text && slices.Contains(footerWords, normalizeHeader(cell.Text)) {
		return js.Trim(cell.Text)
	}
	return ""
}

// isFooterLike says whether a row is a total line: titled with a total or balance word and without a date or without an
// amount (a real last row titled "Total" with both stays a row, with a warning; Splitwise's "Total balance" line has a
// date but no cost), or numbers without a date, a title or a payee.
func isFooterLike(cells []sheet.Cell, columns importColumns, date1904 bool, today string) bool {
	at := func(field string) sheet.Cell {
		if c, mapped := columns[field]; mapped {
			return cellAt(cells, c)
		}
		return sheet.Cell{}
	}
	if totalWordOf(cells, columns) != "" {
		// Ambiguous or implausible: still a date someone wrote.
		date, present := dateOfCell(at("date"), date1904, "", today)
		dated := present && date.code != contract.CostImportRowCodeInvalidDate
		return !dated || at("amount").Kind == sheet.Empty
	}
	return at("date").Kind == sheet.Empty && at("title").Kind == sheet.Empty && at("payee").Kind == sheet.Empty &&
		slices.ContainsFunc(cells, func(c sheet.Cell) bool { return c.Kind == sheet.Number })
}

// importSample is a cell as it is shown, "" for an empty one.
func importSample(cell sheet.Cell, date1904 bool) string {
	if cell.Kind == sheet.Failed {
		return "#ERROR"
	}
	return js.Cut(textOfCell(cell, date1904), 60)
}

func importColumnKind(cells []sheet.Cell, date1904 bool, today string) string {
	dated, numbers, texts := 0, 0, 0
	for _, cell := range cells {
		switch cell.Kind {
		case sheet.Empty:
		case sheet.Serial:
			dated++
		case sheet.Number, sheet.Percent:
			numbers++
		case sheet.Text:
			if date, present := dateOfCell(cell, date1904, "dmy", today); present && date.code == "" {
				dated++
			} else if readAmountText(cell.Text, ".").ok || readAmountText(cell.Text, ",").ok {
				numbers++
			} else {
				texts++
			}
		default:
			texts++
		}
	}
	total := dated + numbers + texts
	switch {
	case total == 0:
		return contract.CostImportColumnKindEmpty
	case dated*5 >= total*4:
		return contract.CostImportColumnKindDate
	case numbers*5 >= total*4:
		return contract.CostImportColumnKindNumber
	case texts*5 >= total*4:
		return contract.CostImportColumnKindText
	}
	return contract.CostImportColumnKindMixed
}

// importRowCells is the cells of the row at an index of the sheet, nil when it holds nothing. rows are in order.
func importRowCells(rows []sheet.Row, index int) []sheet.Cell {
	if i, found := slices.BinarySearchFunc(rows, index, func(r sheet.Row, n int) int { return r.Index - n }); found {
		return rows[i].Cells
	}
	return nil
}

// importNamesByText maps the names of things to their ids, "" for a name that is not unique.
func importNamesByText(c *app.Ctx, table string) (func(string) string, error) {
	rows, err := db.Query[struct{ ID, Name string }](c.DB, "SELECT id, name FROM "+table)
	ids := map[string]string{}
	for _, r := range rows {
		key := costNameKey(r.Name)
		if _, twice := ids[key]; twice {
			ids[key] = ""
		} else {
			ids[key] = r.ID
		}
	}
	return func(text string) string { return ids[costNameKey(text)] }, err
}

var defectNumber = regexp.MustCompile(`^#?` + jsSpace + `*(\d+)`)

// lookups sets what the hauswart CSV's links are found by, read only when a column asks for them.
func (r *rowContext) lookups(c *app.Ctx) (err error) {
	none := func(string) string { return "" }
	r.assetOfText, r.roomOfText, r.defectOfText = none, none, none
	if _, mapped := r.columns["asset"]; mapped {
		if r.assetOfText, err = importNamesByText(c, "assets"); err != nil {
			return err
		}
	}
	if _, mapped := r.columns["room"]; mapped {
		if r.roomOfText, err = importNamesByText(c, "rooms"); err != nil {
			return err
		}
	}
	if _, mapped := r.columns["defect"]; !mapped {
		return nil
	}
	defects, err := db.Query[struct {
		ID     string
		Number int
	}](c.DB, "SELECT id, number FROM defects")
	byNumber := make(map[int]string, len(defects))
	for _, d := range defects {
		byNumber[d.Number] = d.ID
	}
	r.defectOfText = func(text string) string {
		m := defectNumber.FindStringSubmatch(js.Trim(text))
		if m == nil {
			return ""
		}
		n, err := strconv.Atoi(m[1])
		if err != nil {
			return ""
		}
		return byNumber[n]
	}
	return err
}

// readImportRows interprets the data rows. Entries are counted as the rows are read: a file over the cap is refused before the
// rest is read. The cap shrinks with the household, since every entry may book a share for each member.
func readImportRows(rows []sheet.Row, ctx *rowContext) ([]*rowPlan, error) {
	most := min(contract.CostImportMaxEntries, contract.CostImportMaxShares/max(1, len(ctx.people)))
	plans := make([]*rowPlan, 0, len(rows))
	entries := 0
	for _, r := range rows {
		plan := interpretRow(r.Cells, int64(r.Index+1), ctx)
		if totalWordOf(r.Cells, ctx.columns) != "" {
			plan.warnings = append(plan.warnings, rowIssue("title", contract.CostImportRowCodeLooksLikeTotal,
				"The title is a total word but the row has a date and an amount, so it is read as a row; leave it out if it sums up the rows above", ""))
		}
		if r.Hidden {
			plan.warnings = append(plan.warnings, rowIssue("", contract.CostImportRowCodeHiddenRow,
				"The row is hidden in the workbook (by hand or by a filter); it is read like any other", ""))
		}
		if entries += len(plan.entries); entries > most {
			return nil, importRefusal(contract.CostImportErrorCodeTooLarge,
				map[string]any{"limit": contract.CostImportTooLargeLimitCosts, "max": most, "entries": entries},
				"The import would book too many cost entries at once")
		}
		plans = append(plans, plan)
	}
	return plans, nil
}

// importDecision is what an import does with a row.
type importDecision struct {
	plan *rowPlan
	// insert are the entries booking inserts: the row's, less those booked from this file before.
	insert                     []importEntry
	action, skipReason         string
	duplicate, alreadyImported bool
}

func (d *importDecision) skip(reason string) {
	d.action, d.skipReason = contract.CostImportRowActionSkip, reason
}

// earlierImport is what the caller booked from a row of this file before, against what this run would book. Nothing is
// ever booked twice: a row with any record under its keys books nothing, except the parts of a row of several payers that
// were deleted since while every part still there is as this run books it and nothing else is there.
type earlierImport struct {
	// partial: some entries exist, others do not, and the row cannot be completed as it was booked.
	partial bool
	// complete are the entries that complete the row; nil when it is skipped as imported.
	complete []importEntry
	// warning says that what was booked differs from what this run would book.
	warning string
}

// earlierOf is nil when nothing was booked. stored are the entries `e0`, `e1`, ... by part, payment the row's `p`.
func earlierOf(plan *rowPlan, stored []*costRecord, payment *row.Settlement) *earlierImport {
	booked := func(e *costRecord) bool { return e != nil }
	anyEntry := slices.ContainsFunc(stored, booked)
	if !anyEntry && payment == nil {
		return nil
	}
	if plan.payment != nil {
		if payment == nil {
			return &earlierImport{warning: "This row of this file was booked as a cost entry before; it is not recorded again as a payment"}
		}
		r := plan.payment.request
		same := same(payment.FromUserID, r.FromUserID) && same(payment.ToUserID, r.ToUserID) &&
			payment.AmountMinor == r.AmountMinor && payment.Currency == *r.Currency && same(payment.BookID, r.BookID.V)
		if same && !anyEntry {
			return &earlierImport{}
		}
		return &earlierImport{warning: "This row of this file was recorded before with other values; it is not recorded again"}
	}
	planned := plan.entries
	if len(planned) == 0 {
		// The row cannot be read this time (its errors say why), but something of it was booked: it stays as it is.
		return &earlierImport{}
	}
	within, beyond := stored[:min(len(planned), len(stored))], stored[min(len(planned), len(stored)):]
	outside := payment != nil || slices.ContainsFunc(beyond, booked)
	present, allSame := 0, true
	missing := []importEntry{}
	for i, entry := range planned {
		switch {
		case i >= len(within) || within[i] == nil:
			missing = append(missing, entry)
		default:
			present++
			// A planned entry names its currency, so no default is needed.
			allSame = allSame && sameCostRequest(*within[i], entry.request, "")
		}
	}
	switch {
	case present == 0 && payment != nil:
		return &earlierImport{warning: "This row of this file was recorded as a payment before; it is not booked again as a cost entry"}
	case present == 0:
		return &earlierImport{warning: "This row of this file was booked before as other entries; it is not booked again"}
	case present == len(planned) && allSame && !outside:
		return &earlierImport{}
	case present == len(planned):
		return &earlierImport{warning: "This row of this file was booked before with other values; it is not booked again"}
	case allSame && !outside:
		return &earlierImport{complete: missing}
	}
	return &earlierImport{partial: true}
}

// importMatch is what a duplicate is told by: an entry by its book, day, amount and title, a payment by the two people.
type importMatch struct {
	book, date, from, to, currency, title string
	amount                                int64
}

func entryImportKey(book, date string, amount int64, currency, title string) importMatch {
	return importMatch{book: book, date: date, amount: amount, currency: currency,
		title: strings.Join(strings.FieldsFunc(costNameKey(title), isJSSpace), " ")}
}

// importLedger counts the entries and payments that are there already; each one makes one row a duplicate.
type importLedger map[importMatch]int

func (l importLedger) take(key importMatch) bool {
	if l[key] == 0 {
		return false
	}
	l[key]--
	return true
}

// loadImportLedger reads the entries and payments of the sheet's own days, without those booked from this file: the ledger can
// be any size, and a span of years would read all of it.
func loadImportLedger(c *app.Ctx, days []string, imported map[string]bool) (importLedger, error) {
	out := importLedger{}
	entries, err := db.Query[struct {
		ID, BookID, Date string
		AmountMinor      int64
		Currency, Title  string
	}](c.DB, `SELECT id, book_id, date, amount_minor, currency, title FROM cost_entries
		WHERE date IN (SELECT value FROM json_each(?))`, db.JSON{V: days})
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if !imported[e.ID] {
			out[entryImportKey(e.BookID, e.Date, e.AmountMinor, e.Currency, e.Title)]++
		}
	}
	// A payment with a person outside the household (a group book) is never a row of a sheet.
	payments, err := db.List[row.Settlement](c.DB,
		"WHERE date IN (SELECT value FROM json_each(?)) AND from_user_id IS NOT NULL AND to_user_id IS NOT NULL", db.JSON{V: days})
	for _, p := range payments {
		if !imported[p.ID] {
			out[importMatch{book: or(p.BookID, ""), date: p.Date, from: *p.FromUserID, to: *p.ToUserID, amount: p.AmountMinor,
				currency: p.Currency}]++
		}
	}
	return out, err
}

// decideImport says for every row what is done with it: what was booked from this file before, what looks like
// something that is there already, and what is left out.
func decideImport(c *app.Ctx, plans []*rowPlan, options contract.CostImportOptions, ctx *rowContext) ([]*importDecision, error) {
	// What the caller booked from this file before, under every key a row can have whatever this run makes of it: its
	// entries (one per payer, so at most one per member) and its payment.
	parts := max(1, len(ctx.people))
	entryKeys, paymentKeys := map[int64][]string{}, map[int64]string{}
	var allEntries, allPayments, days []string
	for _, p := range plans {
		for _, e := range p.entries {
			days = append(days, e.display.Date)
		}
		if p.payment != nil {
			days = append(days, p.payment.display.Date)
		}
		if p.override == contract.CostImportRowActionSkip {
			continue
		}
		for i := range parts {
			entryKeys[p.row] = append(entryKeys[p.row], ctx.keyOf(p.row, "e"+strconv.Itoa(i)))
		}
		paymentKeys[p.row] = ctx.keyOf(p.row, "p")
		allEntries = append(allEntries, entryKeys[p.row]...)
		allPayments = append(allPayments, paymentKeys[p.row])
	}
	imported, err := findCostsByKeys(c, c.User.ID, allEntries)
	if err != nil {
		return nil, err
	}
	found, err := db.List[row.Settlement](c.DB, "WHERE created_by = ? AND idempotency_key IN (SELECT value FROM json_each(?))",
		c.User.ID, db.JSON{V: allPayments})
	if err != nil {
		return nil, err
	}
	payments := byID(found, func(s row.Settlement) string { return or(s.IdempotencyKey, "") })
	own := map[string]bool{}
	for _, e := range imported {
		own[e.ID] = true
	}
	for _, p := range found {
		own[p.ID] = true
	}
	slices.Sort(days)
	there, err := loadImportLedger(c, slices.Compact(days), own)
	if err != nil {
		return nil, err
	}

	decisions := make([]*importDecision, len(plans))
	for i, plan := range plans {
		d := &importDecision{plan: plan, insert: plan.entries}
		decisions[i] = d
		skipped := plan.override == contract.CostImportRowActionSkip
		// A payment is left out when the request says `payments: skip`, and when the caller may not record it.
		leftOut := plan.isPayment && (options.Payments == "skip" ||
			plan.payment != nil && !mayRecord(c.User, refOf(plan.payment.request.ToUserID, nil)))
		var earlier *earlierImport
		if !skipped {
			stored := make([]*costRecord, parts)
			for j, key := range entryKeys[plan.row] {
				if e, ok := imported[key]; ok {
					stored[j] = &e
				}
			}
			var payment *row.Settlement
			if p, ok := payments[paymentKeys[plan.row]]; ok {
				payment = &p
			}
			earlier = earlierOf(plan, stored, payment)
		}
		switch {
		case earlier != nil && earlier.partial:
			plan.errors = append(plan.errors, rowIssue("", contract.CostImportRowCodeImportedPartially,
				"Part of this row was booked from this file before with other values and part of it is missing; leave the row out, or delete what was booked to book it again", ""))
			plan.entries, d.insert = []importEntry{}, nil
		case earlier != nil && earlier.complete == nil:
			d.alreadyImported, d.insert = true, nil
			if earlier.warning != "" {
				plan.warnings = append(plan.warnings, rowIssue("", contract.CostImportRowCodeImportedDifferently, earlier.warning, ""))
			}
		case !skipped && len(plan.entries) > 0:
			// Nothing of the row was booked from this file, or a part deleted since that completes it as it was booked.
			if earlier != nil {
				d.insert = earlier.complete
			}
			hits := 0
			for _, e := range d.insert {
				shown := e.display
				if there.take(entryImportKey(shown.BookID, shown.Date, shown.AmountMinor, shown.Currency, shown.Title)) {
					hits++
				}
			}
			d.duplicate = hits == len(d.insert)
			if !d.duplicate && hits > 0 {
				plan.warnings = append(plan.warnings, rowIssue("", contract.CostImportRowCodePartialDuplicate,
					"Some of the entries of this row exist already", ""))
			}
		case !skipped && plan.payment != nil && !leftOut:
			// A payment that is left out is no duplicate of anything: it is not booked either way.
			shown := plan.payment.display
			d.duplicate = there.take(importMatch{book: shown.BookID, date: shown.Date, from: shown.FromUserID, to: shown.ToUserID,
				amount: shown.AmountMinor, currency: shown.Currency})
		}

		switch {
		case skipped:
			d.skip(contract.CostImportSkipReasonOverride)
		case d.alreadyImported:
			d.skip(contract.CostImportSkipReasonAlreadyImported)
		case len(plan.errors) > 0:
			d.skip(contract.CostImportSkipReasonInvalid)
		case leftOut:
			d.skip(contract.CostImportSkipReasonPaymentsSkipped)
		case d.duplicate && !options.IncludeDuplicates:
			d.skip(contract.CostImportSkipReasonDuplicate)
		case plan.isPayment:
			d.action = contract.CostImportRowActionPayment
		default:
			d.action = contract.CostImportRowActionEntry
		}
	}
	return decisions, nil
}

// importTags are the tags the booked rows name that do not exist yet, in the order they come up.
type importTags struct {
	list  []contract.CostImportResultUnmatchedCategory
	byKey map[string]int
}

// planTags collects the tags booking creates, as long as there is room for them.
func planTags(c *app.Ctx, decisions []*importDecision) (tags importTags, existing map[string]string, err error) {
	stored, err := db.Query[struct{ ID, Name string }](c.DB, "SELECT id, name FROM cost_tags")
	if err != nil {
		return tags, nil, err
	}
	existing = make(map[string]string, len(stored))
	for _, t := range stored {
		existing[costNameKey(t.Name)] = t.ID
	}
	room := contract.MaxCostTags - len(stored)
	tags = importTags{[]contract.CostImportResultUnmatchedCategory{}, map[string]int{}}
	for _, d := range decisions {
		if d.action != contract.CostImportRowActionEntry {
			continue
		}
		var fresh, unseen []string
		for _, name := range d.plan.tags {
			key := costNameKey(name)
			if _, there := existing[key]; !there {
				fresh = append(fresh, name)
				if _, listed := tags.byKey[key]; !listed {
					unseen = append(unseen, name)
				}
			}
		}
		if len(unseen) > room {
			d.plan.errors = append(d.plan.errors, importIssue{
				Field: new("tags"), Code: contract.CostImportRowCodeTagLimit,
				Message: fmt.Sprintf("There is no room for more tags (at most %d)", contract.MaxCostTags),
				Value:   new(js.Cut(strings.Join(unseen, ", "), 100)),
			})
			d.plan.entries, d.insert = []importEntry{}, nil
			d.skip(contract.CostImportSkipReasonInvalid)
			continue
		}
		room -= len(unseen)
		for _, name := range fresh {
			key := costNameKey(name)
			if i, listed := tags.byKey[key]; listed {
				tags.list[i].Count++
			} else {
				tags.byKey[key] = len(tags.list)
				tags.list = append(tags.list, contract.CostImportResultUnmatchedCategory{Text: name, Count: 1})
			}
		}
	}
	return tags, existing, nil
}

// refuseInvalid is the refusal of a booking while rows have errors: the first of them, with their first error each.
func refuseInvalid(decisions []*importDecision) *app.Error {
	type rowError struct {
		Row int64 `json:"row"`
		importIssue
	}
	invalid, first := 0, []rowError{}
	for _, d := range decisions {
		if d.skipReason != contract.CostImportSkipReasonInvalid {
			continue
		}
		invalid++
		if len(first) < 20 {
			first = append(first, rowError{d.plan.row, d.plan.errors[0]})
		}
	}
	if invalid == 0 {
		return nil
	}
	return importRefusal(contract.CostImportErrorCodeInvalidRows, map[string]any{"invalid": invalid, "errors": first}, "")
}

// buildImport is everything after the parse: mapping, rows, duplicates, counts and the booking itself.
func buildImport(c *app.Ctx, parsed *sheet.File, file importedFile, options contract.CostImportOptions) (out contract.CostImportResult, err error) {
	h, err := loadImportHousehold(c)
	if err != nil {
		return out, err
	}
	booksByID := byID(h.books, func(b importBook) string { return b.ID })
	mapped, err := readImportMaps(options, h, booksByID)
	if err != nil {
		return out, err
	}
	defaults := or(options.Defaults, contract.CostImportDefaultsInput{})
	book, err := importDefaultBook(c, h, booksByID, defaults.BookID)
	if err != nil {
		return out, err
	}
	payer := defaults.PaidByUserID.V
	if payer != nil && !h.isMember[*payer] {
		return out, invalidMapping("defaults.paidByUserId", "Not a member of the household")
	}
	names := memberNames{memberIndex(h.members), mapped.people}

	// The header row and where the data starts.
	rows := parsed.Rows
	var header int
	if options.HeaderRow != nil {
		header = int(*options.HeaderRow) - 1
	} else {
		width := 0
		for _, r := range rows[:min(len(rows), 40)] {
			width = max(width, len(r.Cells))
		}
		found, ok := findHeaderRow(rows, width)
		if !ok {
			type firstRow struct {
				Row   int      `json:"row"`
				Cells []string `json:"cells"`
			}
			first := []firstRow{}
			for _, r := range rows {
				if r.Index < contract.CostImportHeaderScanRows {
					first = append(first, firstRow{r.Index + 1, mapSlice(r.Cells, func(cell sheet.Cell) string {
						return js.Cut(importSample(cell, parsed.Date1904), 50)
					})})
				}
			}
			return out, importRefusal(contract.CostImportErrorCodeNoHeaderRow,
				map[string]any{"rows": first, "sheets": parsed.Sheets, "sheet": parsed.Sheet}, "")
		}
		header = found
	}
	subHeader := header >= 0 && isRoleLabelRow(importRowCells(rows, header+1))
	dataStart := header + 1
	if subHeader {
		dataStart++
	}
	from, _ := slices.BinarySearchFunc(rows, dataStart, func(r sheet.Row, n int) int { return r.Index - n })
	data := rows[from:]
	width := len(importRowCells(rows, header))
	for _, r := range data {
		width = max(width, len(r.Cells))
	}
	headers := make([]string, width)
	if header >= 0 {
		headers = headersOf(importRowCells(rows, header), width)
	}
	var above, below []string
	if cells := importRowCells(rows, header-1); header >= 1 && cells != nil {
		above = headersOf(cells, width)
	}
	if subHeader {
		below = headersOf(importRowCells(rows, header+1), width)
	}
	proposal := proposeMapping(headers, above, below, names)

	// The mapping: the request's parts over the proposal.
	requested := or(options.Mapping, contract.CostImportMappingInput{})
	columns, err := mergeColumns(proposal.columns, requested.Columns)
	if err != nil {
		return out, err
	}
	persons, err := resolvePersons(or(requested.Persons, proposal.persons), columns, h.isMember)
	if err != nil {
		return out, err
	}

	// Footer lines at the end.
	body := len(data)
	for body > 0 && isFooterLike(data[body-1].Cells, columns, parsed.Date1904, c.Today) {
		body--
	}
	footers := data[body:]
	lastRow := dataStart - 1
	if len(data) > 0 {
		lastRow = data[len(data)-1].Index
	}
	empty := max(0, lastRow-dataStart+1-len(data))
	data = data[:body]
	if len(data) > contract.CostImportMaxRows {
		return out, importRefusal(contract.CostImportErrorCodeTooManyRows, map[string]any{
			"limit": contract.CostImportMaxRows, "rows": len(data), "sheets": parsed.Sheets, "sheet": parsed.Sheet,
		}, "")
	}

	texts := func(column int, into []string) []string {
		for _, r := range data {
			if cell := cellAt(r.Cells, column); cell.Kind == sheet.Text {
				into = append(into, cell.Text)
			}
		}
		return into
	}
	var dateTexts, amountTexts []string
	if column, ok := columns["date"]; ok {
		dateTexts = texts(column, nil)
	}
	if column, ok := columns["amount"]; ok {
		amountTexts = texts(column, nil)
	}
	for _, p := range persons.Columns {
		amountTexts = texts(int(p.Column), amountTexts)
	}

	ctx := &rowContext{
		today: c.Today, date1904: parsed.Date1904, columns: columns, persons: persons,
		dateOrder: or(requested.DateOrder, columnDateOrder(dateTexts)), book: book, paidByUserID: payer,
		category: or(defaults.Category, contract.CostCategoryOther), currency: or(defaults.Currency, h.currency),
		splitMode: defaults.SplitMode, people: h.people, names: names,
		categoryMap: mapped.categories, bookMap: mapped.books,
		keyOf: func(row int64, part string) string { return importKey(file.sha, parsed.Sheet, row, part) },
	}
	if requested.DecimalSeparator != nil {
		ctx.decimalSeparator = *requested.DecimalSeparator
	} else {
		ctx.decimalSeparator = columnDecimalSeparator(amountTexts)
	}
	ctx.bookOfText = bookFinder(h.books, mapped.books)
	if err := ctx.lookups(c); err != nil {
		return out, err
	}
	ctx.overrides = map[int64]string{}
	for _, o := range options.RowOverrides {
		ctx.overrides[o.Row] = o.Action
	}

	plans, err := readImportRows(data, ctx)
	if err != nil {
		return out, err
	}
	decisions, err := decideImport(c, plans, options, ctx)
	if err != nil {
		return out, err
	}
	tags, existingTags, err := planTags(c, decisions)
	if err != nil {
		return out, err
	}
	if !options.DryRun {
		if !options.SkipInvalid {
			if refused := refuseInvalid(decisions); refused != nil {
				return out, refused
			}
		}
		if out.Booked, err = bookImport(c, decisions, tags, existingTags); err != nil {
			return out, err
		}
	}

	// The rows a client sees: the window it asked for, and those that need a look. Total lines are listed too: the person
	// sees what was left out.
	listed := mapSlice(decisions, func(d *importDecision) contract.CostImportResultRow { return importRow(d) })
	attention := []contract.CostImportResultRow{}
	for i, d := range decisions {
		if len(d.plan.errors) > 0 || len(d.plan.warnings) > 0 || d.duplicate {
			attention = append(attention, listed[i])
		}
	}
	for _, r := range footers {
		// The total word names the line (Splitwise's starts with a date).
		title := totalWordOf(r.Cells, columns)
		for i := 0; title == "" && i < len(r.Cells); i++ {
			title = importSample(r.Cells[i], parsed.Date1904)
		}
		line := importRow(&importDecision{
			plan:   &rowPlan{row: int64(r.Index + 1), summary: contract.CostImportResultRowSummary{Title: filled(&title)}},
			action: contract.CostImportRowActionSkip, skipReason: contract.CostImportSkipReasonFooter,
		})
		listed, attention = append(listed, line), append(attention, line)
	}

	out.DryRun, out.Layout, out.HeaderRow = options.DryRun, proposal.layout, int64(header+1)
	out.File = contract.CostImportResultFile{Format: parsed.Format, Bytes: file.bytes, Sha256: file.sha,
		Date1904: parsed.Date1904, Delimiter: filled(&parsed.Delimiter)}
	out.Sheet = parsed.Sheet
	out.Sheets = mapSlice(parsed.Sheets, func(s sheet.Info) contract.CostImportResultSheet {
		return contract.CostImportResultSheet{Name: s.Name, Hidden: s.Hidden, Rows: int64(s.Rows)}
	})
	out.Columns = make([]contract.CostImportResultColumn, width)
	for i := range out.Columns {
		cells := make([]sheet.Cell, len(data))
		samples := []string{}
		for j, r := range data {
			cells[j] = cellAt(r.Cells, i)
			if text := importSample(cells[j], parsed.Date1904); text != "" && len(samples) < contract.CostImportSamples {
				samples = append(samples, text)
			}
		}
		out.Columns[i] = contract.CostImportResultColumn{Index: int64(i), Letter: columnLetter(i), Header: js.Cut(headers[i], 200),
			Samples: samples, Kind: importColumnKind(cells[:min(len(cells), 200)], parsed.Date1904, c.Today)}
	}
	if out.Mapping, err = wireImportMapping(columns, persons, requested); err != nil {
		return out, err
	}
	hasError := func(code string) bool {
		return slices.ContainsFunc(plans, func(p *rowPlan) bool {
			return slices.ContainsFunc(p.errors, func(e importIssue) bool { return e.Code == code })
		})
	}
	out.Dates = contract.CostImportResultDates{Order: filled(&ctx.dateOrder), NeedsOrder: hasError(contract.CostImportRowCodeDateAmbiguous)}
	out.Amounts = contract.CostImportResultAmounts{Separator: filled(&ctx.decimalSeparator),
		NeedsSeparator: hasError(contract.CostImportRowCodeAmountAmbiguous)}
	out.Defaults = contract.CostImportResultDefaults{BookID: book.ID, PaidByUserID: payer, Category: ctx.category,
		Currency: ctx.currency, SplitMode: ctx.splitMode}

	preview := or(options.Preview, contract.CostImportOptionsPreview{Limit: 100})
	start := int(min(preview.Offset, int64(len(listed))))
	out.Rows = listed[start:min(start+int(preview.Limit), len(listed))]
	out.Issues = attention[:min(len(attention), contract.CostImportMaxIssues)]
	out.IssuesTruncated = len(attention) > contract.CostImportMaxIssues
	out.Preview = contract.CostImportResultPreview{Offset: preview.Offset, Limit: preview.Limit, Total: int64(len(listed))}

	out.Counts, out.Totals = countImport(decisions, h.currency)
	out.Counts.Empty, out.Counts.Footer = int64(empty), int64(len(footers))
	out.Unmatched, out.Mapped = importTexts(plans, mapped)
	out.NewTags = tags.list
	return out, nil
}

// bookFinder finds the book a text names: by the request's map, then by name, then by slug. The lookups are built once:
// a member can create any number of books, and the CSV export names a book in every row.
func bookFinder(books []importBook, mapped map[string]importBook) func(string) (importBook, bool) {
	byName, bySlug := map[string]importBook{}, map[string]importBook{}
	for _, b := range books {
		if key := costNameKey(b.Name); byName[key].ID == "" {
			byName[key] = b
		}
		if bySlug[b.Slug].ID == "" {
			bySlug[b.Slug] = b
		}
	}
	return func(text string) (importBook, bool) {
		if book, ok := mapped[normalizeHeader(text)]; ok {
			return book, true
		}
		if book, ok := byName[costNameKey(text)]; ok {
			return book, true
		}
		book, ok := bySlug[strings.ToLower(js.Trim(text))]
		return book, ok
	}
}

func wireImportMapping(columns importColumns, persons contract.CostImportPersonsInput, requested contract.CostImportMappingInput) (out contract.CostImportResultMapping, err error) {
	raw, err := json.Marshal(columns)
	if err != nil {
		return out, err
	}
	out.Persons = contract.CostImportResultMappingPersons{Mode: persons.Mode, ShareUnit: persons.ShareUnit, Columns: persons.Columns}
	out.DateOrder, out.DecimalSeparator = requested.DateOrder, requested.DecimalSeparator
	return out, json.Unmarshal(raw, &out.Columns)
}

func importRow(d *importDecision) contract.CostImportResultRow {
	p := d.plan
	out := contract.CostImportResultRow{
		Row: p.row, Action: d.action, SkipReason: filled(&d.skipReason), Summary: p.summary,
		Entries:   mapSlice(p.entries, func(e importEntry) contract.CostImportResultRowEntry { return e.display }),
		Duplicate: d.duplicate, AlreadyImported: d.alreadyImported, Errors: p.errors, Warnings: p.warnings,
	}
	if p.payment != nil {
		out.Payment = &p.payment.display
	}
	return out
}

// countImport is the counts and the totals by currency over the whole sheet.
func countImport(decisions []*importDecision, household string) (counts contract.CostImportResultCounts, out []contract.CostImportResultTotal) {
	totals := map[string]*contract.CostImportResultTotal{}
	totalOf := func(currency string) *contract.CostImportResultTotal {
		if totals[currency] == nil {
			totals[currency] = &contract.CostImportResultTotal{Currency: currency}
		}
		return totals[currency]
	}
	counts.Rows = int64(len(decisions))
	for _, d := range decisions {
		if d.duplicate {
			counts.Duplicates++
		}
		if d.alreadyImported {
			counts.AlreadyImported++
		}
		if len(d.plan.warnings) > 0 {
			counts.Warnings++
		}
		switch d.skipReason {
		case contract.CostImportSkipReasonOverride:
			counts.SkippedBy.Override++
		case contract.CostImportSkipReasonInvalid:
			counts.SkippedBy.Invalid++
		case contract.CostImportSkipReasonAlreadyImported:
			counts.SkippedBy.AlreadyImported++
		case contract.CostImportSkipReasonPaymentsSkipped:
			counts.SkippedBy.PaymentsSkipped++
		case contract.CostImportSkipReasonDuplicate:
			counts.SkippedBy.Duplicate++
		}
		switch d.action {
		case contract.CostImportRowActionSkip:
			counts.Skipped++
		case contract.CostImportRowActionPayment:
			if d.plan.payment == nil {
				continue
			}
			counts.Payments++
			shown := d.plan.payment.display
			t := totalOf(shown.Currency)
			t.Payments++
			t.PaymentsMinor += shown.AmountMinor
			if shown.Currency != household {
				counts.OtherCurrency++
			}
		case contract.CostImportRowActionEntry:
			counts.EntryRows++
			if slices.ContainsFunc(d.plan.warnings, func(w importIssue) bool { return w.Code == contract.CostImportRowCodeSeveralPayers }) {
				counts.SeveralPayers++
			}
			other := false
			for _, e := range d.insert {
				counts.Entries++
				t := totalOf(e.display.Currency)
				t.Entries++
				t.AmountMinor += e.display.AmountMinor
				other = other || e.display.Currency != household
			}
			if other {
				counts.OtherCurrency++
			}
		}
	}
	counts.Invalid = counts.SkippedBy.Invalid
	counts.Valid = counts.Rows - counts.Invalid
	out = []contract.CostImportResultTotal{}
	for _, currency := range slices.Sorted(maps.Keys(totals)) {
		out = append(out, *totals[currency])
	}
	return counts, out
}

// importTally counts the texts of a sheet that matched nothing, each under its normalized form with its first spelling.
type importTally struct {
	list  []contract.CostImportResultUnmatchedCategory
	byKey map[string]int
}

func (t *importTally) add(text string) {
	key := normalizeHeader(text)
	if i, ok := t.byKey[key]; ok {
		t.list[i].Count++
		return
	}
	if t.byKey == nil {
		t.byKey = map[string]int{}
	}
	t.byKey[key] = len(t.list)
	t.list = append(t.list, contract.CostImportResultUnmatchedCategory{Text: text, Count: 1})
}

func (t *importTally) counted() []contract.CostImportResultUnmatchedCategory {
	slices.SortStableFunc(t.list, func(a, b contract.CostImportResultUnmatchedCategory) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), strings.Compare(a.Text, b.Text))
	})
	return t.list[:min(len(t.list), contract.CostImportMaxUnmatched)]
}

// importMappedList is the entries of a request's map that resolved texts of the sheet, with the rows they resolved.
func importMappedList[T any](rows map[string]int64, texts map[string]string, wired func(key, text string, count int64) T) []T {
	keys := slices.SortedFunc(maps.Keys(rows), func(a, b string) int {
		return cmp.Or(cmp.Compare(rows[b], rows[a]), strings.Compare(texts[a], texts[b]))
	})
	out := make([]T, len(keys))
	for i, key := range keys {
		out[i] = wired(key, texts[key], rows[key])
	}
	return out
}

func importTexts(plans []*rowPlan, m importMaps) (contract.CostImportResultUnmatched, contract.CostImportResultMapped) {
	var categories, books, people importTally
	categoryRows, bookRows, personRows := map[string]int64{}, map[string]int64{}, map[string]int64{}
	for _, p := range plans {
		if p.unmatched.category != "" {
			categories.add(p.unmatched.category)
		}
		if p.unmatched.book != "" {
			books.add(p.unmatched.book)
		}
		for _, text := range p.unmatched.people {
			people.add(text)
		}
		if p.mapped.category != "" {
			categoryRows[p.mapped.category]++
		}
		if p.mapped.book != "" {
			bookRows[p.mapped.book]++
		}
		for _, key := range p.mapped.people {
			personRows[key]++
		}
	}
	return contract.CostImportResultUnmatched{Categories: categories.counted(), Books: books.counted(), People: people.counted()},
		contract.CostImportResultMapped{
			Categories: importMappedList(categoryRows, m.categoryKey, func(key, text string, n int64) contract.CostImportResultMappedCategory {
				return contract.CostImportResultMappedCategory{Text: text, Count: n, Category: m.categories[key]}
			}),
			Books: importMappedList(bookRows, m.bookText, func(key, text string, n int64) contract.CostImportResultMappedBook {
				return contract.CostImportResultMappedBook{Text: text, Count: n, BookID: m.books[key].ID}
			}),
			People: importMappedList(personRows, m.personText, func(key, text string, n int64) contract.CostImportResultMappedPeople {
				return contract.CostImportResultMappedPeople{Text: text, Count: n, UserID: m.people[key]}
			}),
		}
}
