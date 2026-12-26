package core

import (
	"cmp"
	"encoding/json/v2"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/sheet"
)

// recordedCell is a cell as the TypeScript parser has it: null, a string, a number, a boolean, or an object that says
// serial, percent or error.
type recordedCell struct{ sheet.Cell }

func (r *recordedCell) UnmarshalJSON(b []byte) error {
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	switch v := v.(type) {
	case string:
		r.Cell = sheet.Cell{Kind: sheet.Text, Text: v}
	case float64:
		r.Cell = sheet.Cell{Kind: sheet.Number, Num: v}
	case bool:
		r.Cell = sheet.Cell{Kind: sheet.Bool}
		if v {
			r.Num = 1
		}
	case map[string]any:
		if n, ok := v["serial"].(float64); ok {
			r.Cell = sheet.Cell{Kind: sheet.Serial, Num: n}
		} else if n, ok := v["percent"].(float64); ok {
			r.Cell = sheet.Cell{Kind: sheet.Percent, Num: n}
		} else {
			r.Cell = sheet.Cell{Kind: sheet.Failed}
		}
	}
	return nil
}

type recordedRow struct {
	R      int            `json:"r"`
	Cells  []recordedCell `json:"cells"`
	Hidden bool           `json:"hidden"`
}

func (r recordedRow) row() sheet.Row {
	return sheet.Row{Index: r.R, Hidden: r.Hidden, Cells: mapSlice(r.Cells, func(c recordedCell) sheet.Cell { return c.Cell })}
}

func rowCellsOf(r *recordedRow) []sheet.Cell {
	if r == nil {
		return nil
	}
	return r.row().Cells
}

// recordedMap is a Map or a list, a Set among them.
type recordedMap[V any] struct {
	Map []pairOf[V] `json:"$map"`
}

type pairOf[V any] struct {
	Key   string
	Value V
}

func (p *pairOf[V]) UnmarshalJSON(b []byte) error {
	var pair [2]any
	if err := json.Unmarshal(b, &pair); err != nil {
		return err
	}
	p.Key, _ = pair[0].(string)
	if pair[1] == nil {
		return nil
	}
	text, err := json.Marshal(pair[1])
	if err != nil {
		return err
	}
	return json.Unmarshal(text, &p.Value)
}

func (m recordedMap[V]) goMap() map[string]V {
	out := map[string]V{}
	for _, p := range m.Map {
		out[p.Key] = p.Value
	}
	return out
}

type recordedTexts []string

func (t *recordedTexts) UnmarshalJSON(b []byte) error {
	var set struct {
		Set []string `json:"$set"`
	}
	if len(b) > 0 && b[0] == '{' {
		err := json.Unmarshal(b, &set)
		*t = set.Set
		return err
	}
	return json.Unmarshal(b, (*[]string)(t))
}

type recordedMember struct {
	ID    string   `json:"id"`
	Names []string `json:"names"`
}

func namesOf(members []recordedMember, mapped recordedMap[*string]) memberNames {
	return memberNames{memberIndex(mapSlice(members, func(m recordedMember) importMember {
		return importMember{ID: m.ID, Names: m.Names}
	})), mapped.goMap()}
}

type recordedPerson struct {
	UserID string `json:"userId"`
	Fine   int64  `json:"fine"`
}

func personValues(values []recordedPerson) []personValue {
	return mapSlice(values, func(v recordedPerson) personValue { return personValue{v.UserID, v.Fine} })
}

// mapOf writes a map the way the recorder writes a Map, in the order of the keys given.
func mapOf(values map[string]int64, keys []string) map[string]any {
	pairs := [][]any{}
	for _, k := range keys {
		if v, ok := values[k]; ok {
			pairs = append(pairs, []any{k, v})
		}
	}
	return map[string]any{"$map": pairs}
}

// partsAnswer is what partsFromAmounts and the like answer in TypeScript, which keeps the order of the values when it
// takes them as they are and sorts them when it divides.
func partsAnswer(values []recordedPerson, result importParts, divided bool) map[string]any {
	ids, sum := []string{}, int64(0)
	for _, v := range values {
		if v.Fine > 0 {
			ids, sum = append(ids, v.UserID), sum+v.Fine
		}
	}
	if result.code != "" {
		return map[string]any{"ok": false, "code": result.code, "sum": sum}
	}
	if divided || result.weighted {
		slices.Sort(ids)
	}
	return map[string]any{"ok": true, "parts": mapOf(result.parts, distinct(ids)), "weighted": result.weighted}
}

func TestImportPure(t *testing.T) {
	golden.Replay(t, "testdata/costs_import_pure.json.gz", map[string]any{
		"plainDecimal": plainDecimal,
		"fineOfDecimal": func(text string, exponent int) *int64 {
			if fine, ok := fineOfDecimal(text, exponent); ok {
				return &fine
			}
			return nil
		},
		"minorOfFine":    minorOfFine,
		"currencyOfText": func(text string) *string { return filled(new(currencyOfText(text))) },
		"readAmountText": func(input, separator string) map[string]any {
			read := readAmountText(input, separator)
			if !read.ok {
				return map[string]any{"ok": false, "ambiguous": read.ambiguous}
			}
			return map[string]any{"ok": true, "decimal": read.decimal, "currency": filled(&read.currency), "percent": read.percent}
		},
		"columnDecimalSeparator": func(texts recordedTexts) *string { return filled(new(columnDecimalSeparator(texts))) },
		"amountOfCell": func(cell recordedCell, exponent int, separator string) any {
			value, present := amountOfCell(cell.Cell, exponent, separator)
			switch {
			case !present:
				return nil
			case !value.ok:
				return map[string]any{"ok": false, "ambiguous": value.ambiguous}
			}
			return map[string]any{"ok": true, "fine": value.fine, "currency": filled(&value.currency), "percent": value.percent}
		},
		"serialToDate": func(serial float64, date1904 bool) *string { return filled(new(serialToDate(serial, date1904))) },
		"readTextDate": func(input, order string) map[string]any {
			read := readTextDate(input, order)
			switch read.kind {
			case "date":
				return map[string]any{"kind": read.kind, "date": read.date}
			case "ambiguous":
				return map[string]any{"kind": read.kind, "dmy": filled(&read.dmy), "mdy": filled(&read.mdy)}
			}
			return map[string]any{"kind": read.kind}
		},
		"columnDateOrder": func(texts recordedTexts) *string { return filled(new(columnDateOrder(texts))) },
		"dateOfCell": func(cell recordedCell, ctx struct {
			Date1904 bool   `json:"date1904"`
			Order    string `json:"order"`
			Today    string `json:"today"`
		}) any {
			read, present := dateOfCell(cell.Cell, ctx.Date1904, ctx.Order, ctx.Today)
			switch {
			case !present:
				return nil
			case read.code != "":
				return map[string]any{"ok": false, "code": read.code}
			}
			return map[string]any{"ok": true, "date": read.date}
		},
		"textOfCell": func(cell recordedCell, date1904 bool) *string { return filled(new(textOfCell(cell.Cell, date1904))) },
		"booleanOfCell": func(cell recordedCell) *bool {
			value, _ := booleanOfCell(cell.Cell)
			return value
		},
		"normalizeHeader": normalizeHeader,
		"fieldOfHeader":   func(header string) *string { return filled(new(fieldOfHeader(header))) },
		"personOfHeader": func(header string) any {
			if p, ok := personOfHeader(header); ok {
				return map[string]any{"role": p.role, "name": filled(&p.name)}
			}
			return nil
		},
		"headersOf": func(r *recordedRow, width int) []string { return headersOf(rowCellsOf(r), width) },
		"memberOfName": func(name string, members []recordedMember, mapped recordedMap[*string]) *string {
			id, _ := namesOf(members, mapped).of(name)
			return id
		},
		"findHeaderRow": func(rows []recordedRow, width int) *int {
			if at, ok := findHeaderRow(mapSlice(rows, recordedRow.row), width); ok {
				return &at
			}
			return nil
		},
		"isRoleLabelRow": func(r *recordedRow) bool { return isRoleLabelRow(rowCellsOf(r)) },
		"proposeMapping": func(in struct {
			Headers   []string             `json:"headers"`
			Above     []string             `json:"above"`
			Below     []string             `json:"below"`
			Members   []recordedMember     `json:"members"`
			PersonMap recordedMap[*string] `json:"personMap"`
		}) map[string]any {
			out := proposeMapping(in.Headers, in.Above, in.Below, namesOf(in.Members, in.PersonMap))
			return map[string]any{"layout": out.layout, "columns": out.columns, "persons": out.persons}
		},
		"columnLetter": columnLetter,
		"categoryOfText": func(text string, categories recordedMap[string]) *string {
			return filled(new(categoryOfText(text, categories.goMap())))
		},
		"partsFromAmounts": func(amount int64, values []recordedPerson) map[string]any {
			return partsAnswer(values, partsFromAmounts(amount, personValues(values)), false)
		},
		"partsFromPercents": func(amount int64, values []recordedPerson) map[string]any {
			return partsAnswer(values, partsFromPercents(amount, personValues(values)), true)
		},
		"partsFromWeights": func(amount int64, values []recordedPerson) map[string]any {
			return partsAnswer(values, partsFromWeights(amount, personValues(values)), true)
		},
		"splitForParts": func(amount int64, parts recordedMap[int64], people []struct {
			ID           string `json:"id"`
			OwnershipBPS int64  `json:"ownershipBps"`
		}) map[string]any {
			members := make([]money.Person, len(people))
			for i, p := range people {
				members[i] = money.Person{ID: p.ID, OwnershipBPS: p.OwnershipBPS}
			}
			split := splitForParts(amount, parts.goMap(), members)
			if split.mode == contract.CostSplitModeEqual {
				// A nil slice would be written as an empty list, which is not what nil means here.
				var narrowed any
				if split.participants != nil {
					narrowed = split.participants
				}
				return map[string]any{"splitMode": split.mode, "participantIds": narrowed}
			}
			return map[string]any{"splitMode": split.mode, "shareAmounts": mapSlice(split.amounts, func(a money.PersonAmount) map[string]any {
				return map[string]any{"userId": a.UserID, "amountMinor": a.AmountMinor}
			})}
		},
		"splitAmongPayers": func(payers []struct {
			UserID      string `json:"userId"`
			AmountMinor int64  `json:"amountMinor"`
		}, parts recordedMap[int64]) []map[string]any {
			given := make([]money.PersonAmount, len(payers))
			for i, p := range payers {
				given[i] = money.PersonAmount{UserID: p.UserID, AmountMinor: p.AmountMinor}
			}
			out := []map[string]any{}
			for _, own := range splitAmongPayers(given, parts.goMap()) {
				out = append(out, map[string]any{"userId": own.userID, "amountMinor": own.amountMinor,
					"parts": mapOf(own.parts, slices.Sorted(maps.Keys(own.parts)))})
			}
			return out
		},
	},
		// Whether a cell holds anything is its kind in Go.
		"hasValue")
}

type recordedFile struct {
	Format    string        `json:"format"`
	Sheets    []sheet.Info  `json:"sheets"`
	Sheet     string        `json:"sheet"`
	Rows      []recordedRow `json:"rows"`
	Date1904  bool          `json:"date1904"`
	Delimiter string        `json:"delimiter"`
}

// asRefusal gives a refusal of the importer the shape the recorded error has: the code of details.code.
func asRefusal(err error) error {
	known := app.AsError(err)
	if known == nil {
		return err
	}
	details, ok := known.Details.(map[string]any)
	code, coded := details["code"].(string)
	if !ok || !coded {
		return err
	}
	rest := maps.Clone(details)
	delete(rest, "code")
	return &app.Error{Code: code, Message: known.Message, Details: rest}
}

func TestImportRecorded(t *testing.T) {
	golden.ReplayDB(t, "testdata/costs_import.json.gz", map[string]any{
		"importKey": func(_ *app.Ctx, sha, sheetName string, row int64, part string) string {
			return importKey(sha, sheetName, row, part)
		},
		"buildImport": func(c *app.Ctx, parsed recordedFile, in struct {
			FileSha string         `json:"fileSha"`
			Bytes   int64          `json:"bytes"`
			Options map[string]any `json:"options"`
			Today   string         `json:"today"`
			Caller  struct {
				ID   string `json:"id"`
				Role string `json:"role"`
			} `json:"caller"`
		}) (contract.CostImportResult, error) {
			c.Today, c.User = in.Today, &app.User{ID: in.Caller.ID, Role: in.Caller.Role}
			text, err := json.Marshal(in.Options)
			if err != nil {
				return contract.CostImportResult{}, err
			}
			var options contract.CostImportOptions
			if err := json.Unmarshal(text, &options); err != nil {
				return contract.CostImportResult{}, err
			}
			file := sheet.File{Format: parsed.Format, Sheets: parsed.Sheets, Sheet: parsed.Sheet,
				Rows: mapSlice(parsed.Rows, recordedRow.row), Date1904: parsed.Date1904, Delimiter: parsed.Delimiter}
			out, err := buildImport(c, &file, importedFile{in.FileSha, in.Bytes}, options)
			return out, asRefusal(err)
		},
	},
		// The upload itself is what the route tests send.
		"importCosts")
}

// An import books in bulk. The rows it writes, and the finance offers it links, must be those booking each request by
// hand gives.
func TestImportBooksAsByHand(t *testing.T) {
	book := func(t *testing.T, bulk bool) []string {
		c := app.New(golden.NewDB(t).Session(), time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC).UnixMilli())
		must := func(err error) {
			t.Helper()
			if err != nil {
				t.Fatal(err)
			}
		}
		for _, name := range []string{"a", "b"} {
			_, err := db.Insert[row.User](c.DB, db.Set{"id": name, "username": name, "password_hash": "-", "role": "admin",
				"locale": "de", "ownership_bps": 5000})
			must(err)
		}
		c.User = &app.User{ID: "a", Role: contract.UserRoleAdmin}
		home, err := defaultCostBook(c)
		must(err)
		room, err := CreateRoom(c, contract.CreateRoomRequest{Name: "Cellar"})
		must(err)
		defect, err := CreateDefect(c, contract.CreateDefectRequest{Title: "Leak", RoomID: some(room.ID)})
		must(err)
		tag, err := CreateCostTag(c, contract.CreateCostTagRequest{Name: "boiler"})
		must(err)
		connection, err := db.Insert[row.Connection](c.DB, db.Set{"kind": "kept", "user_id": "a", "base_url": "https://example.org",
			"token_enc": "-", "allow_insecure_tls": false, "enabled": true, "config_json": map[string]any{}, "status": "ok",
			"consecutive_failures": 0})
		must(err)
		_, err = insertSuggestion(c, connection.ID, "a", contract.FinanceSuggestionKindCost, "t1", contract.CostSuggestionPayload{
			Source: contract.CostSourceFinanceTransaction, Date: "2026-02-03", AmountMinor: 4200, Currency: "CHF", Title: "Hardware store",
			Category: contract.CostCategoryRepair,
		}, nil, contract.FinanceSuggestionStatusPending)
		must(err)

		entry := func(key, title string, amount int64, mode string) contract.CreateCostRequest {
			return contract.CreateCostRequest{BookID: &home.ID, Date: new("2026-02-03"), Title: title, AmountMinor: amount,
				Currency: new("CHF"), Category: contract.CostCategoryRepair, SplitMode: &mode, IdempotencyKey: &key}
		}
		ownership := entry("1", "Plumber", 1001, contract.CostSplitModeOwnership)
		narrowed := entry("2", "Paint", 333, contract.CostSplitModeEqual)
		narrowed.ParticipantIDs, narrowed.PaidByUserID = []string{"b"}, some("b")
		custom := entry("3", "Lamp", -900, contract.CostSplitModeCustom)
		custom.ShareAmounts = []contract.CostShareAmountInput{{UserID: new("b"), AmountMinor: 600}, {UserID: new("a"), AmountMinor: 300}}
		custom.PaidByUserID, custom.CountsAsExpense = some("a"), new(false)
		custom.Payee, custom.Notes = some("Example AG"), some("returned")
		linked := entry("4", "Pipe", 500, contract.CostSplitModeNone)
		linked.DefectID, linked.TagIDs = some(defect.ID), []string{tag.ID, tag.ID}
		offered := entry("5", "Hardware store", 4200, contract.CostSplitModeEqual)
		offered.PaidByUserID = some("a")
		payment := contract.CreateSettlementRequest{BookID: some(home.ID), FromUserID: new("b"), ToUserID: new("a"), AmountMinor: 150,
			Currency: new("CHF"), Date: new("2026-02-04"), Note: some("back"), IdempotencyKey: new("p")}
		costs := []contract.CreateCostRequest{ownership, narrowed, custom, linked, offered}
		must(c.Tx(func() error {
			if bulk {
				return cmp.Or(insertImportedCosts(c, costs), insertImportedPayments(c, []contract.CreateSettlementRequest{payment}))
			}
			for _, in := range costs {
				if _, err := insertCost(c, NewCost{CreateCostRequest: in, CreatedBy: &c.User.ID}); err != nil {
					return err
				}
			}
			_, err := createSettlement(c, payment, &c.User.ID)
			return err
		}))

		var out []string
		for _, query := range []string{
			`SELECT json_array(idempotency_key, date, title, amount_minor, currency, category, asset_id IS NULL, room_id IS NULL,
				defect_id IS NULL, payee, notes, paid_by_user_id, split_mode, counts_as_expense, deductible, source, created_by,
				review_needed, ai_task_id, exchange_rate, created_at) FROM cost_entries ORDER BY idempotency_key`,
			`SELECT json_array(e.idempotency_key, s.user_id, s.participant_id, s.share_bps, s.share_minor) FROM cost_entry_shares s
				JOIN cost_entries e ON e.id = s.entry_id ORDER BY 1`,
			`SELECT json_array(e.idempotency_key, t.tag_id IS NULL) FROM cost_entry_tags t JOIN cost_entries e ON e.id = t.entry_id ORDER BY 1`,
			`SELECT json_array(f.kind, f.status, e.idempotency_key) FROM finance_suggestions f
				LEFT JOIN cost_entries e ON e.id = json_extract(f.payload_json, '$.entryId')`,
			`SELECT json_array(from_user_id, to_user_id, amount_minor, currency, date, note, created_by, idempotency_key, created_at)
				FROM settlements`,
		} {
			rows, err := db.Query[string](c.DB, query)
			must(err)
			out = append(out, rows...)
		}
		return out
	}
	byHand, inBulk := book(t, false), book(t, true)
	slices.Sort(byHand)
	slices.Sort(inBulk)
	if !slices.Equal(byHand, inBulk) {
		t.Errorf("by hand\n%s\nin bulk\n%s", strings.Join(byHand, "\n"), strings.Join(inBulk, "\n"))
	}
	if !slices.ContainsFunc(inBulk, func(r string) bool { return strings.HasPrefix(r, `["link",`) }) {
		t.Error("the waiting offer was not linked")
	}
}
