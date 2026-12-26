package core

import (
	"cmp"
	"maps"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type costJoined struct {
	row.CostEntry
	BookName        string
	BookTaxRelevant bool
	AssetName       *string
	RoomName        *string
	DefectNumber    *int64
	DefectTitle     *string
	ServiceLogTitle *string
	PaidByName      *string
	CommentCount    int64
	// FuelLogID is the fill that booked the entry, which then owns its amount, currency and date.
	FuelLogID *string
	Rowid     int64
}

// costPerson is a bearer or payer of an entry with the name and, for an entry with a frozen conversion, the part in the
// household currency.
type costPerson struct {
	money.Part
	Name      *string
	Converted *int64
}

type costRecord struct {
	costJoined
	customSplitBy *string
	shares        []costPerson
	payers        []costPerson
	tags          []contract.CostTagRef
}

func queryCosts(c *app.Ctx, rest string, args ...any) ([]costJoined, error) {
	return db.Query[costJoined](c.DB, "SELECT "+row.CostEntryTable.Cols("e")+`, b.name, b.tax_relevant, a.name, r.name,
		d.number, d.title, s.title, coalesce(u.display_name, u.username), `+commentCount("cost", "e.id")+`,
		(SELECT fuel_logs.id FROM fuel_logs WHERE fuel_logs.cost_entry_id = e.id LIMIT 1), e.rowid
		FROM cost_entries e
		JOIN cost_books b ON b.id = e.book_id
		LEFT JOIN assets a ON a.id = e.asset_id
		LEFT JOIN rooms r ON r.id = e.room_id
		LEFT JOIN defects d ON d.id = e.defect_id
		LEFT JOIN service_log s ON s.id = e.service_log_id
		LEFT JOIN users u ON u.id = e.paid_by_user_id `+rest, args...)
}

// personNames are the names of members (by their account) and people outside the household (by their row).
func personNames(c *app.Ctx, members, outside []string) (map[string]*string, error) {
	rows, err := db.Query[struct {
		ID   string
		Name *string
	}](c.DB, "SELECT id, "+userName+" FROM users WHERE id IN (?) UNION ALL SELECT id, name FROM cost_book_participants WHERE id IN (?)",
		db.In(members), db.In(outside))
	out := make(map[string]*string, len(rows))
	for _, r := range rows {
		out[r.ID] = r.Name
	}
	return out, err
}

// converted splits the converted amount of an entry in proportion to the parts in its own currency.
func converted(parts []costPerson, base *int64) {
	if base == nil {
		return
	}
	weights := make([]int64, len(parts))
	for i, p := range parts {
		weights[i] = p.AmountMinor
	}
	for i, amount := range money.ConvertParts(weights, *base) {
		parts[i].Converted = &amount
	}
}

// costRecords adds to the entries the shares and payers with the part of the amount each bears or paid, and the tags.
func costRecords(c *app.Ctx, entries []costJoined) ([]costRecord, error) {
	out := make([]costRecord, len(entries))
	if len(entries) == 0 {
		return out, nil
	}
	ids := mapSlice(entries, func(e costJoined) string { return e.ID })
	shares, err := entryShares(c, "WHERE s.entry_id IN (?)", db.In(ids))
	if err != nil {
		return nil, err
	}
	payerRows, err := entryPayers(c, "WHERE p.entry_id IN (?)", db.In(ids))
	if err != nil {
		return nil, err
	}
	tags, err := tagsOfEntries(c, ids)
	if err != nil {
		return nil, err
	}
	members, outside := []string{}, []string{}
	name := func(id string, isOutside bool) {
		if isOutside {
			outside = append(outside, id)
		} else {
			members = append(members, id)
		}
	}
	for i, e := range entries {
		r := &out[i]
		r.costJoined, r.tags = e, tags[e.ID]
		if r.tags == nil {
			r.tags = []contract.CostTagRef{}
		}
		r.customSplitBy = money.CustomSplitBy(e.SplitMode, e.AmountMinor, shares[e.ID])
		for _, part := range money.AmountsFor(e.AmountMinor, shares[e.ID]) {
			r.shares = append(r.shares, costPerson{Part: part})
			name(part.UserID, part.Outside)
		}
		for _, p := range money.PayersOf(e.AmountMinor, e.PaidByUserID, payerRows[e.ID]) {
			amount := p.AmountMinor
			if e.AmountMinor < 0 {
				amount = -amount
			}
			r.payers = append(r.payers, costPerson{Part: money.Part{UserID: p.UserID, Outside: p.Outside, AmountMinor: amount}})
			name(p.UserID, p.Outside)
		}
		converted(r.shares, e.BaseAmountMinor)
		// The parts of the payers are positive weights of a signed amount.
		converted(r.payers, e.BaseAmountMinor)
	}
	names, err := personNames(c, distinct(members), distinct(outside))
	if err != nil {
		return nil, err
	}
	for i := range out {
		for _, list := range [][]costPerson{out[i].shares, out[i].payers} {
			for j := range list {
				list[j].Name = names[list[j].UserID]
			}
		}
	}
	return out, nil
}

// findCostWhere is the first entry that fits, nil when there is none.
func findCostWhere(c *app.Ctx, where string, args ...any) (*costRecord, error) {
	entries, err := queryCosts(c, where+" LIMIT 1", args...)
	if err != nil || len(entries) == 0 {
		return nil, err
	}
	records, err := costRecords(c, entries)
	if err != nil {
		return nil, err
	}
	return &records[0], nil
}

func costByID(c *app.Ctx, id string) (costRecord, error) {
	r, err := findCostWhere(c, "WHERE e.id = ?", id)
	if err != nil || r == nil {
		return costRecord{}, orNotFound(err, "Cost entry")
	}
	return *r, nil
}

func wireCost(c *app.Ctx, r costRecord) contract.CostEntry {
	out := wire[contract.CostEntry](r.costJoined, "NotesHTML", "PaidByParticipantID", "Payers", "CustomSplitBy", "Shares", "Bearers",
		"ExchangeRate", "ConvertedAmountMinor", "ConvertedCurrency", "Tags", "ProviderURL", "ReceiptTaskID", "FinanceLinked")
	out.PaidByParticipantID = schema.Maybe[string](nil)
	if len(r.payers) == 1 && r.payers[0].Outside {
		out.PaidByParticipantID = some(r.payers[0].UserID)
	}
	out.Payers = mapSlice(r.payers, func(p costPerson) contract.CostPayer {
		userID, participantID := personRef{p.UserID, p.Outside}.columns()
		return contract.CostPayer{UserID: userID, ParticipantID: participantID, Name: p.Name, Outside: p.Outside,
			AmountMinor: p.AmountMinor, ConvertedAmountMinor: p.Converted}
	})
	out.CustomSplitBy = schema.Maybe(r.customSplitBy)
	// The old field lists the household's members only, `bearers` everybody.
	out.Shares = []contract.CostShare{}
	out.Bearers = []contract.CostBearer{}
	for _, s := range r.shares {
		if !s.Outside {
			out.Shares = append(out.Shares, contract.CostShare{UserID: s.UserID, UserName: s.Name, ShareBps: s.ShareBPS, AmountMinor: s.AmountMinor})
		}
		userID, participantID := personRef{s.UserID, s.Outside}.columns()
		out.Bearers = append(out.Bearers, contract.CostBearer{UserID: userID, ParticipantID: participantID, Name: s.Name, Outside: s.Outside,
			ShareBps: s.ShareBPS, AmountMinor: s.AmountMinor, ConvertedAmountMinor: s.Converted})
	}
	out.ExchangeRate = schema.Maybe(r.ExchangeRate)
	out.ConvertedAmountMinor = schema.Maybe(r.BaseAmountMinor)
	out.ConvertedCurrency = schema.Maybe(r.BaseCurrency)
	out.Tags = r.tags
	// The address of the item in the person's own finance app is theirs alone.
	if c.User != nil && r.CreatedBy != nil && *r.CreatedBy == c.User.ID {
		out.ProviderURL = r.ProviderURL
	}
	out.ReceiptTaskID = r.AITaskID
	out.FinanceLinked = r.ProviderRef != nil
	return out
}

// costDetail is one entry as the API answers it, with its notes rendered.
func costDetail(c *app.Ctx, r costRecord) contract.CostEntry {
	out := wireCost(c, r)
	out.NotesHTML = noteHTML(r.Notes)
	return out
}

// GetCost is one entry with its notes rendered.
func GetCost(c *app.Ctx, id string) (contract.CostEntry, error) {
	r, err := costByID(c, id)
	if err != nil {
		return contract.CostEntry{}, err
	}
	return costDetail(c, r), nil
}

// costYear is the first and last day of a year.
func costYear(year int64) (from, to string) {
	return dates.Format(int(year), 1, 1), dates.Format(int(year), 12, 31)
}

// entryHasTag is the condition on cost_entries e that the entry carries a tag.
const entryHasTag = "EXISTS (SELECT 1 FROM cost_entry_tags t WHERE t.entry_id = e.id AND t.tag_id = ?)"

// costCursor is where a page of the list ends: newest first by date, then by when it was entered.
type costCursor struct {
	D string `json:"d"`
	T int64  `json:"t"`
	R int64  `json:"r"`
}

func ListCosts(c *app.Ctx, q contract.ListCostsQuery) (page contract.Page[contract.CostEntry], err error) {
	if q.BookID != nil {
		if _, err := getCostBookRow(c, *q.BookID); err != nil {
			return page, err
		}
	}
	if q.TagID != nil {
		if _, err := getCostTagRow(c, *q.TagID); err != nil {
			return page, err
		}
	}
	var f db.Filter
	if q.Year != nil {
		from, to := costYear(*q.Year)
		f.Add("e.date >= ? AND e.date <= ?", from, to)
	}
	for _, by := range []struct {
		condition string
		value     *string
	}{
		{"e.date >= ?", q.From}, {"e.date <= ?", q.To}, {"e.book_id = ?", q.BookID}, {"e.category = ?", q.Category},
		{"e.asset_id = ?", q.AssetID}, {"e.room_id = ?", q.RoomID}, {"e.defect_id = ?", q.DefectID}, {entryHasTag, q.TagID},
	} {
		if filled(by.value) != nil {
			f.Add(by.condition, *by.value)
		}
	}
	if filled(q.PaidBy) != nil {
		who := *q.PaidBy
		if who == "me" && c.User != nil {
			who = c.User.ID
		}
		// An entry with several payers names the one who paid most in its column: the others are in the payer rows.
		f.Add(`e.paid_by_user_id = ? OR EXISTS (SELECT 1 FROM cost_entry_payers p WHERE p.entry_id = e.id AND (p.user_id = ? OR p.participant_id = ?))`,
			who, who, who)
	}
	if q.ReviewNeeded != nil {
		f.Add("e.review_needed = ?", *q.ReviewNeeded)
	}
	if filled(q.Q) != nil {
		pattern := likePattern(*q.Q)
		f.Add(`lower(e.title) LIKE ? ESCAPE '\' OR lower(e.payee) LIKE ? ESCAPE '\' OR lower(e.notes) LIKE ? ESCAPE '\'`, pattern, pattern, pattern)
	}
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[costCursor](*q.Cursor)
		if err != nil {
			return page, err
		}
		f.Add("(e.date, e.created_at, e.rowid) < (?, ?, ?)", at.D, at.T, at.R)
	}
	entries, err := queryCosts(c, f.Where()+" ORDER BY e.date DESC, e.created_at DESC, e.rowid DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return page, err
	}
	entries, next := app.PageOf(entries, q.Limit, func(e costJoined) any { return costCursor{e.Date, int64(e.CreatedAt), e.Rowid} })
	records, err := costRecords(c, entries)
	if err != nil {
		return page, err
	}
	return contract.Page[contract.CostEntry]{
		Items:      mapSlice(records, func(r costRecord) contract.CostEntry { return wireCost(c, r) }),
		NextCursor: next,
	}, nil
}

// CostOrigin is what a finance provider adds to an entry booked from one of its items; Source is "" for an entry made by
// hand and tied to a suggestion afterwards.
type CostOrigin struct {
	Source string
	TiedOrigin
}

// NewCost is an entry to book.
type NewCost struct {
	contract.CreateCostRequest
	CreatedBy *string
	Origin    *CostOrigin
	// RecurrenceID and RecurrenceDate name the occurrence of a recurring cost the entry stands for.
	RecurrenceID, RecurrenceDate *string
}

// assertDeductible: the tax class means something in a tax relevant book only. Elsewhere only the one the entry has
// already may be repeated.
func assertDeductible(book row.CostBook, deductible, current string) error {
	unknown := contract.CostDeductibleUnknown
	if !book.TaxRelevant && deductible != unknown && deductible != cmp.Or(current, unknown) {
		return app.InvalidField("deductible", "The tax class only applies to cost books that are tax relevant")
	}
	return nil
}

// preparedCost is what a new entry is split by and who paid it.
type preparedCost struct {
	book      row.CostBook
	splitMode string
	shares    []money.Share
	payers    []money.PersonAmount
	tagIDs    []string
}

// prepareCost checks a new entry against everything before it is written: the references, the book, the people, the
// split and the tags. currentDeductible is the tax class a template has already.
func prepareCost(c *app.Ctx, in contract.CreateCostRequest, currentDeductible string) (p preparedCost, err error) {
	if err := cmp.Or(
		refer[row.Asset](c, in.AssetID.V, "assetId", "Asset does not exist"),
		referRoom(c, in.RoomID.V),
		refer[row.Defect](c, in.DefectID.V, "defectId", "Defect does not exist"),
		refer[row.ServiceLog](c, in.ServiceLogID.V, "serviceLogId", "Service log entry does not exist"),
	); err != nil {
		return p, err
	}
	if filled(in.BookID) != nil {
		p.book, err = requireOpenCostBook(c, *in.BookID, "bookId")
	} else {
		p.book, err = defaultCostBook(c)
	}
	if err != nil {
		return p, err
	}
	r, err := loadRoster(c, &p.book.ID)
	if err != nil {
		return p, err
	}
	p.payers, _, err = resolvePayers(r, payerRequest{in.PaidByUserID, in.PaidByParticipantID, in.Payers}, in.AmountMinor, nil)
	if err != nil {
		return p, err
	}
	p.splitMode = or(in.SplitMode, p.book.DefaultSplitMode)
	p.shares, err = resolveSplit(r, p.splitMode, splitRequest{in.Shares, in.ShareAmounts, in.ParticipantIDs, in.OutsideParticipantIDs}, in.AmountMinor, nil)
	if err != nil {
		return p, err
	}
	if err := assertDeductible(p.book, cmp.Or(in.Deductible, contract.CostDeductibleUnknown), currentDeductible); err != nil {
		return p, err
	}
	p.tagIDs, err = requireTagIDs(c, in.TagIDs)
	return p, err
}

// entryPlace is the asset and room of an entry: what it names, else those of its service log entry or defect.
func entryPlace(c *app.Ctx, in contract.CreateCostRequest) (assetID, roomID *string, err error) {
	assetID, roomID = in.AssetID.V, in.RoomID.V
	if in.ServiceLogID.V != nil && assetID == nil {
		log, err := db.Get[row.ServiceLog](c.DB, *in.ServiceLogID.V)
		if err != nil {
			return nil, nil, err
		}
		if log != nil {
			assetID = &log.AssetID
		}
	}
	if in.DefectID.V != nil && (assetID == nil || roomID == nil) {
		defect, err := db.Get[row.Defect](c.DB, *in.DefectID.V)
		if err != nil || defect == nil {
			return assetID, roomID, err
		}
		assetID, roomID = cmp.Or(assetID, defect.AssetID), cmp.Or(roomID, defect.RoomID)
	}
	return assetID, roomID, nil
}

// insertCost books an entry without reading it back and answers its id.
func insertCost(c *app.Ctx, in NewCost) (string, error) {
	var id string
	var provider *CostOrigin
	err := c.Tx(func() error {
		p, err := prepareCost(c, in.CreateCostRequest, "")
		if err != nil {
			return err
		}
		if in.ReceiptTaskID != nil {
			if err := assertTaskOpenForBooking(c, *in.ReceiptTaskID); err != nil {
				return err
			}
		}
		household, err := GetHousehold(c)
		if err != nil {
			return err
		}
		currency := or(in.Currency, household.Currency)
		frozen, _, err := resolveConversion(conversionRequest{
			rate:      schema.Opt[string]{Set: in.ExchangeRate != nil, V: in.ExchangeRate},
			converted: schema.Opt[int64]{Set: in.ConvertedAmountMinor != nil, V: in.ConvertedAmountMinor},
		}, in.AmountMinor, currency, household.Currency)
		if err != nil {
			return err
		}
		provider = in.Origin
		if in.FinanceSuggestionID != nil {
			tied, err := claimSuggestion(c, in.CreatedBy, *in.FinanceSuggestionID, in.AmountMinor, currency, in.CreatedBy)
			if err != nil {
				return err
			}
			if provider == nil {
				provider = &CostOrigin{TiedOrigin: tied}
			}
		}
		assetID, roomID, err := entryPlace(c, in.CreateCostRequest)
		if err != nil {
			return err
		}
		paidBy, payerRows := money.StoredPayers(p.payers)
		set := db.Set{
			"book_id": p.book.ID, "date": or(in.Date, c.Today), "title": in.Title, "amount_minor": in.AmountMinor, "currency": currency,
			"category": in.Category, "asset_id": assetID, "room_id": roomID, "defect_id": in.DefectID.V,
			"service_log_id": in.ServiceLogID.V, "payee": in.Payee.V, "notes": in.Notes.V, "paid_by_user_id": paidBy,
			"split_mode":        p.splitMode,
			"counts_as_expense": or(in.CountsAsExpense, contract.CostCategoryCountsAsExpense[in.Category]),
			"deductible":        cmp.Or(in.Deductible, contract.CostDeductibleUnknown),
			"source":            contract.CostSourceManual,
			"recurrence_id":     in.RecurrenceID, "recurrence_date": in.RecurrenceDate,
			"created_by": in.CreatedBy, "idempotency_key": in.IdempotencyKey,
			// Booked on the strength of a receipt somebody else read: a person confirms it once.
			"review_needed": in.ReceiptTaskID != nil, "ai_task_id": in.ReceiptTaskID,
			"created_at": c.Instant(),
		}
		frozen.put(set)
		if in.RecurrenceID != nil {
			set["source"] = contract.CostSourceRecurring
		}
		if provider != nil {
			set["source"] = cmp.Or(provider.Source, set["source"].(string))
			set["provider_connection_id"], set["provider_ref"], set["provider_url"] = provider.ConnectionID, provider.Ref, provider.URL
		}
		entry, err := db.Insert[row.CostEntry](c.DB, set)
		if err != nil {
			return err
		}
		id = entry.ID
		if err := cmp.Or(writeShares(c, id, p.shares), writePayers(c, id, payerRows), writeEntryTags(c, id, p.tagIDs)); err != nil {
			return err
		}
		// The transaction this entry stands for may be waiting in the payer's inbox already.
		if provider == nil {
			if _, err := linkWaitingOffer(c, entry); err != nil {
				return err
			}
		}
		if in.FinanceSuggestionID != nil {
			if err := tieSuggestion(c, *in.FinanceSuggestionID, id); err != nil {
				return err
			}
		}
		if in.ReceiptTaskID != nil {
			return takeLease(c, *in.ReceiptTaskID, in.CreatedBy)
		}
		return nil
	})
	if db.IsUnique(err) {
		// The key's own index is for RecordCost to answer; the provider's index means the item is booked already.
		if in.CreatedBy != nil && filled(in.IdempotencyKey) != nil {
			if existing, findErr := findCostByKey(c, *in.CreatedBy, *in.IdempotencyKey); findErr != nil || existing != nil {
				return "", cmp.Or(findErr, err)
			}
		}
		if in.RecurrenceID != nil {
			return "", app.Conflict("This occurrence is already booked")
		}
		return "", costConflict(contract.CostConflictCodeSuggestionDecided, "This item of the finance provider is already booked", nil)
	}
	if err != nil {
		return "", err
	}
	if provider != nil {
		return id, OnFinanceLinksPending.Emit(c, provider.ConnectionID)
	}
	return id, nil
}

// CreateCost books an entry. The split is frozen with it. Defaults: today, the household currency, and the asset or room
// of the linked service log entry or defect.
func CreateCost(c *app.Ctx, in NewCost) (contract.CostEntry, error) {
	id, err := insertCost(c, in)
	if err != nil {
		return contract.CostEntry{}, err
	}
	return GetCost(c, id)
}

// findCostsByKeys is the entries the person booked with these keys, by key.
func findCostsByKeys(c *app.Ctx, createdBy string, keys []string) (map[string]costRecord, error) {
	entries, err := queryCosts(c, "WHERE e.created_by = ? AND e.idempotency_key IN (SELECT value FROM json_each(?))", createdBy, db.JSON{V: keys})
	if err != nil {
		return nil, err
	}
	records, err := costRecords(c, entries)
	return byID(records, func(r costRecord) string { return or(r.IdempotencyKey, "") }), err
}

func findCostByKey(c *app.Ctx, createdBy, key string) (*costRecord, error) {
	found, err := findCostsByKeys(c, createdBy, []string{key})
	if r, ok := found[key]; ok {
		return &r, err
	}
	return nil, err
}

// RecordCost is CreateCost for a request that may be sent twice: with an idempotency key the caller's earlier entry is
// answered (replayed) and nothing is booked; the same key for a different entry is a 409.
func RecordCost(c *app.Ctx, in contract.CreateCostRequest) (out contract.CostEntry, replayed bool, err error) {
	createdBy := c.UserID()
	replay := func() (bool, error) {
		if filled(in.IdempotencyKey) == nil || createdBy == nil {
			return false, nil
		}
		existing, err := findCostByKey(c, *createdBy, *in.IdempotencyKey)
		if err != nil || existing == nil {
			return false, err
		}
		household, err := GetHousehold(c)
		if err != nil {
			return false, err
		}
		if !sameCostRequest(*existing, in, household.Currency) {
			return false, costConflict(contract.CostConflictCodeIdempotencyKeyReused, "This idempotency key was used for another cost entry", nil)
		}
		out = costDetail(c, *existing)
		return true, nil
	}
	if replayed, err = replay(); err != nil || replayed {
		return out, replayed, err
	}
	out, err = CreateCost(c, NewCost{CreateCostRequest: in, CreatedBy: createdBy})
	if db.IsUnique(err) {
		if raced, replayErr := replay(); replayErr != nil || raced {
			return out, raced, replayErr
		}
	}
	return out, false, err
}

// sameCostRequest says whether a retry names the entry: what it leaves to the defaults accepts whatever the first
// request got. Notes, payee, device and the other links do not count.
func sameCostRequest(e costRecord, in contract.CreateCostRequest, household string) bool {
	return e.AmountMinor == in.AmountMinor &&
		e.Currency == or(in.Currency, household) &&
		e.Category == in.Category &&
		e.Title == in.Title &&
		(in.BookID == nil || e.BookID == *in.BookID) &&
		(in.Date == nil || e.Date == *in.Date) &&
		samePayers(e, in) &&
		same(e.AITaskID, in.ReceiptTaskID) &&
		sameSplit(e, in) &&
		sameConversion(e, in)
}

// sameSplit compares the split a retry names: the mode, the shares in percent, the exact amounts or the participants.
func sameSplit(e costRecord, in contract.CreateCostRequest) bool {
	if in.SplitMode != nil && e.SplitMode != *in.SplitMode {
		return false
	}
	bearers := byID(e.shares, func(p costPerson) string { return p.UserID })
	id := func(userID, participantID *string) string { return refOf(userID, participantID).ID }
	if in.Shares != nil {
		if e.SplitMode != contract.CostSplitModeCustom || or(e.customSplitBy, "") != contract.CostCustomSplitByPercent ||
			len(in.Shares) != len(bearers) {
			return false
		}
		for _, s := range in.Shares {
			if bearer, ok := bearers[id(s.UserID, s.ParticipantID)]; !ok || bearer.ShareBPS != s.ShareBps {
				return false
			}
		}
	}
	if in.ShareAmounts != nil {
		if or(e.customSplitBy, "") != contract.CostCustomSplitByAmount || len(in.ShareAmounts) != len(bearers) {
			return false
		}
		for _, s := range in.ShareAmounts {
			bearer, ok := bearers[id(s.UserID, s.ParticipantID)]
			if !ok || max(bearer.AmountMinor, -bearer.AmountMinor) != s.AmountMinor {
				return false
			}
		}
	}
	if in.ParticipantIDs != nil || in.OutsideParticipantIDs != nil {
		named := distinct(slices.Concat(in.ParticipantIDs, in.OutsideParticipantIDs))
		if len(named) != len(bearers) {
			return false
		}
		for _, n := range named {
			if _, ok := bearers[n]; !ok {
				return false
			}
		}
	}
	return true
}

func samePayers(e costRecord, in contract.CreateCostRequest) bool {
	paid := map[string]int64{}
	for _, p := range e.payers {
		paid[p.UserID] = max(p.AmountMinor, -p.AmountMinor)
	}
	whole := max(e.AmountMinor, -e.AmountMinor)
	switch {
	case in.Payers != nil:
		for _, p := range in.Payers {
			if amount, ok := paid[refOf(p.UserID, p.ParticipantID).ID]; !ok || amount != p.AmountMinor {
				return false
			}
		}
		return len(in.Payers) == len(paid)
	case in.PaidByParticipantID != nil:
		return len(paid) == 1 && paid[*in.PaidByParticipantID] == whole
	case !in.PaidByUserID.Set:
		return true
	case in.PaidByUserID.V == nil:
		return len(paid) == 0
	}
	return len(paid) == 1 && paid[*in.PaidByUserID.V] == whole
}

func sameConversion(e costRecord, in contract.CreateCostRequest) bool {
	switch {
	case in.ExchangeRate != nil:
		return same(e.ExchangeRate, in.ExchangeRate)
	case in.ConvertedAmountMinor != nil:
		return e.BaseAmountMinor != nil && max(*e.BaseAmountMinor, -*e.BaseAmountMinor) == *in.ConvertedAmountMinor
	}
	return true
}

// changes says whether a patch names another value than the current one.
func changes[T comparable](patch *T, current T) bool { return patch != nil && *patch != current }

// UpdateCost changes an entry. One a fill of the fuel log booked keeps its amount, currency, date and device: only that
// fill, naming itself in fuelLogID, may move them.
func UpdateCost(c *app.Ctx, id string, patch contract.UpdateCostRequest, fuelLogID *string) (contract.CostEntry, error) {
	var pending []string
	err := c.Tx(func() (err error) {
		pending, err = updateCost(c, id, patch, fuelLogID)
		return err
	})
	if err != nil {
		return contract.CostEntry{}, err
	}
	for _, connectionID := range pending {
		if err := OnFinanceLinksPending.Emit(c, connectionID); err != nil {
			return contract.CostEntry{}, err
		}
	}
	return GetCost(c, id)
}

// updateCost writes the change and answers the finance connections whose back-links are to be written again.
func updateCost(c *app.Ctx, id string, patch contract.UpdateCostRequest, fuelLogID *string) ([]string, error) {
	current, err := costByID(c, id)
	if err != nil {
		return nil, err
	}
	assetChanges := patch.AssetID.Set && !same(patch.AssetID.V, current.AssetID)
	if current.FuelLogID != nil && !same(current.FuelLogID, fuelLogID) &&
		(changes(patch.AmountMinor, current.AmountMinor) || changes(patch.Currency, current.Currency) ||
			changes(patch.Date, current.Date) || assetChanges) {
		return nil, app.Conflict("This cost entry was booked by a fuel log entry; change its amount, currency and date there, its device is the vehicle and stays").
			With(map[string]any{"fuelLogId": current.FuelLogID})
	}
	if err := cmp.Or(
		refer[row.Asset](c, patch.AssetID.V, "assetId", "Asset does not exist"),
		referRoom(c, patch.RoomID.V),
		refer[row.Defect](c, patch.DefectID.V, "defectId", "Defect does not exist"),
		refer[row.ServiceLog](c, patch.ServiceLogID.V, "serviceLogId", "Service log entry does not exist"),
	); err != nil {
		return nil, err
	}

	moved := changes(patch.BookID, current.BookID)
	var book row.CostBook
	if moved {
		book, err = requireOpenCostBook(c, *patch.BookID, "bookId")
	} else {
		book, err = getCostBookRow(c, current.BookID)
	}
	if err != nil {
		return nil, err
	}
	r, err := loadRoster(c, &book.ID)
	if err != nil {
		return nil, err
	}
	// The people the entry has already may stay named although they are archived in the book by now.
	keep := map[string]bool{}
	currentShares := make([]money.Share, len(current.shares))
	for i, s := range current.shares {
		keep[s.UserID] = true
		currentShares[i] = money.Share{UserID: s.UserID, Outside: s.Outside}
	}
	currentPayers := make([]money.PersonAmount, len(current.payers))
	for i, p := range current.payers {
		keep[p.UserID] = true
		currentPayers[i] = money.PersonAmount{UserID: p.UserID, Outside: p.Outside, AmountMinor: max(p.AmountMinor, -p.AmountMinor)}
	}
	if patch.Deductible != nil {
		if err := assertDeductible(book, *patch.Deductible, current.Deductible); err != nil {
			return nil, err
		}
	}

	nextAmount := or(patch.AmountMinor, current.AmountMinor)
	nextCurrency := or(patch.Currency, current.Currency)
	sizeChanged := max(nextAmount, -nextAmount) != max(current.AmountMinor, -current.AmountMinor)
	household, err := GetHousehold(c)
	if err != nil {
		return nil, err
	}
	var tagIDs []string
	if patch.TagIDs != nil {
		if tagIDs, err = requireTagIDs(c, patch.TagIDs); err != nil {
			return nil, err
		}
	}
	tied, err := tieByHand(c, current, patch.FinanceSuggestionID, nextAmount, nextCurrency)
	if err != nil {
		return nil, err
	}

	mode := or(patch.SplitMode, current.SplitMode)
	nextShares, err := nextSplit(r, current, patch, mode, nextAmount, keep)
	if err != nil {
		return nil, err
	}

	// Who paid. paidByUserId as the entry shows it is no change for an entry with payer rows: a client that sends back
	// what it read must not turn 60/40 into one payer.
	_, stored := money.StoredPayers(currentPayers)
	request := payerRequest{patch.PaidByUserID, patch.PaidByParticipantID, patch.Payers}
	if request.paidByUserID.V != nil && request.payers == nil && request.paidByParticipantID == nil && len(stored) > 0 &&
		same(request.paidByUserID.V, current.PaidByUserID) {
		request = payerRequest{}
	}
	nextPayers, paidAnew, err := resolvePayers(r, request, nextAmount, keep)
	if err != nil {
		return nil, err
	}
	if !paidAnew && sizeChanged && len(stored) > 0 {
		nextPayers, paidAnew = money.ScalePayers(currentPayers, max(nextAmount, -nextAmount)), true
	}

	// Moving an entry into another book: everybody on it has to be a person of that book.
	if moved {
		bearers, payers := currentShares, currentPayers
		if nextShares != nil {
			bearers = nextShares
		}
		if paidAnew {
			payers = nextPayers
		}
		fits := func(userID string, outside bool) bool {
			person, ok := r.get(userID)
			return ok && person.Outside == outside
		}
		if slices.ContainsFunc(bearers, func(s money.Share) bool { return !fits(s.UserID, s.Outside) }) ||
			slices.ContainsFunc(payers, func(p money.PersonAmount) bool { return !fits(p.UserID, p.Outside) }) {
			return nil, app.InvalidFieldWith("bookId", "The entry names people who are not part of that cost book",
				map[string]any{"code": "book_people", "entryCount": 1})
		}
		// A group book has no ownership split: an entry that keeps one is refused.
		if r.group && mode == contract.CostSplitModeOwnership {
			return nil, bookSplitRefusal(1)
		}
	}

	frozen, converts, err := resolveConversion(conversionRequest{patch.ExchangeRate, patch.ConvertedAmountMinor}, nextAmount, nextCurrency, household.Currency)
	if err == nil && !converts {
		frozen, converts, err = carryConversion(conversionOf(current.ExchangeRate, current.BaseAmountMinor, current.BaseCurrency),
			current.AmountMinor, current.Currency, nextAmount, nextCurrency, household.Currency, "entry")
	}
	if err != nil {
		return nil, err
	}

	set := db.From(patch, "amountMinor", "paidByUserId", "paidByParticipantId", "splitMode", "shares", "shareAmounts",
		"participantIds", "outsideParticipantIds", "payers", "exchangeRate", "convertedAmountMinor", "tagIds", "financeSuggestionId")
	set.Patch("amount_minor", patch.AmountMinor)
	set.Patch("split_mode", patch.SplitMode)
	// What an entry says about its tax class means nothing in a book without one: moving it there starts over.
	if moved && !book.TaxRelevant && patch.Deductible == nil && current.Deductible != contract.CostDeductibleUnknown {
		set["deductible"] = contract.CostDeductibleUnknown
	}
	var paidRows []money.PersonAmount
	if paidAnew {
		var paidBy *string
		paidBy, paidRows = money.StoredPayers(nextPayers)
		set["paid_by_user_id"] = paidBy
	}
	if converts {
		frozen.put(set)
	}
	if changes(patch.Category, current.Category) && patch.CountsAsExpense == nil &&
		current.CountsAsExpense == contract.CostCategoryCountsAsExpense[current.Category] {
		set["counts_as_expense"] = contract.CostCategoryCountsAsExpense[*patch.Category]
	}
	pending := []string{}
	if tied != nil {
		set["provider_connection_id"], set["provider_ref"], set["provider_url"] = tied.ConnectionID, tied.Ref, tied.URL
		set["provider_link_id"], set["link_synced_at"] = nil, nil
		pending = append(pending, tied.ConnectionID)
	}
	if connection := current.ProviderConnectionID; connection != nil && (changes(patch.Title, current.Title) || assetChanges) {
		set["link_synced_at"] = nil
		pending = append(pending, *connection)
	}

	// A change of the tags alone still counts as a change of the entry: updated_at is always written.
	_, err = db.Update[row.CostEntry](c.DB, set, "WHERE id = ?", id)
	if tied != nil && db.IsUnique(err) {
		return nil, costConflict(contract.CostConflictCodeSuggestionDecided, "This item of the finance provider is already booked", nil)
	}
	if err != nil {
		return nil, err
	}
	if nextShares != nil {
		if err := writeShares(c, id, nextShares); err != nil {
			return nil, err
		}
	}
	if paidAnew {
		if err := writePayers(c, id, paidRows); err != nil {
			return nil, err
		}
	}
	// Exact parts stand for one amount: once its size changes they no longer add up, and the frozen basis points split
	// the new amount.
	if nextShares == nil && sizeChanged {
		if _, err := db.Update[row.CostEntryShare](c.DB, db.Set{"share_minor": nil}, "WHERE entry_id = ? AND share_minor IS NOT NULL", id); err != nil {
			return nil, err
		}
	}
	if tagIDs != nil {
		if err := writeEntryTags(c, id, tagIDs); err != nil {
			return nil, err
		}
	}
	if tied != nil {
		return pending, tieSuggestion(c, *patch.FinanceSuggestionID, id)
	}
	return pending, nil
}

// tieByHand claims a suggestion for an entry that exists, nil when there is nothing to tie.
func tieByHand(c *app.Ctx, current costRecord, suggestionID *string, amount int64, currency string) (*TiedOrigin, error) {
	if suggestionID == nil {
		return nil, nil
	}
	if c.User != nil {
		if is, err := isTiedTo(c, c.User.ID, *suggestionID, current.ID); err != nil || is {
			return nil, err
		}
	}
	if current.ProviderRef != nil || current.ProviderConnectionID != nil {
		return nil, costConflict(contract.CostConflictCodeEntryTied, "This cost entry is tied to a finance item already", nil)
	}
	tied, err := claimSuggestion(c, c.UserID(), *suggestionID, amount, currency, current.CreatedBy)
	return &tied, err
}

// nextSplit is the shares a patch puts in place of the frozen ones, nil when they stay.
func nextSplit(r roster, current costRecord, patch contract.UpdateCostRequest, mode string, amount int64, keep map[string]bool) ([]money.Share, error) {
	request := splitRequest{patch.Shares, patch.ShareAmounts, patch.ParticipantIDs, patch.OutsideParticipantIDs}
	custom := contract.CostSplitModeCustom
	switch {
	case patch.Shares != nil || patch.ShareAmounts != nil:
		switch {
		case patch.Shares != nil && patch.ShareAmounts != nil:
			return nil, app.InvalidField("shareAmounts", "Give either shares or share amounts, not both")
		case mode != custom && patch.Shares != nil:
			return nil, app.InvalidField("shares", "Shares are only allowed for a custom split")
		case mode != custom:
			return nil, app.InvalidField("shareAmounts", "Share amounts are only allowed for a custom split")
		}
		return resolveSplit(r, custom, request, amount, keep)
	case request.narrowed():
		if mode != contract.CostSplitModeEqual {
			return nil, app.InvalidField(request.participantField(), "Participants are only allowed for an equal split")
		}
		return resolveSplit(r, mode, request, amount, keep)
	case patch.SplitMode == nil:
		return nil, nil
	case mode != custom:
		return resolveSplit(r, mode, splitRequest{}, amount, keep)
	case current.SplitMode != custom:
		return nil, app.InvalidField("shares", "Shares or share amounts are required for a custom split")
	}
	return nil, nil
}

// DeleteCost removes an entry with its shares, comments and attachments; a back-link in the finance provider is queued
// for removal. An entry of a fill goes with the fill.
func DeleteCost(c *app.Ctx, id string) error {
	var connection *string
	err := c.Tx(func() error {
		current, err := costByID(c, id)
		if err != nil {
			return err
		}
		if current.FuelLogID != nil {
			return app.Conflict("This cost entry was booked by a fuel log entry; delete the fuel log entry instead").
				With(map[string]any{"fuelLogId": current.FuelLogID})
		}
		if filled(current.ProviderConnectionID) != nil && filled(current.ProviderLinkID) != nil {
			connection = current.ProviderConnectionID
			if _, err := db.Insert[row.CostLinkRemoval](c.DB, db.Set{"connection_id": *connection, "link_id": *current.ProviderLinkID}); err != nil {
				return err
			}
		}
		if err := deleteByID[row.CostEntry](c, id, "Cost entry"); err != nil {
			return err
		}
		if err := OnCostEntryDeleted.Emit(c, id); err != nil {
			return err
		}
		return removeOwnedAttachments(c, "cost", id)
	})
	if err != nil || connection == nil {
		return err
	}
	return OnFinanceLinksPending.Emit(c, *connection)
}

// CountReviewNeeded is how many entries, in any book and year, a person still has to review.
func CountReviewNeeded(c *app.Ctx) (int64, error) {
	return db.Count[row.CostEntry](c.DB, "WHERE review_needed = 1")
}

// flagCostsForReview asks for a look at these entries again: who reviewed them before is forgotten.
func flagCostsForReview(c *app.Ctx, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	_, err := db.Update[row.CostEntry](c.DB, db.Set{"review_needed": true, "reviewed_at": nil, "reviewed_by_user_id": nil},
		"WHERE id IN (?)", db.In(ids))
	return err
}

// ReviewCost marks an entry as reviewed by the caller. Reviewing one nobody has to review changes nothing, so a double
// click keeps who reviewed it first.
func ReviewCost(c *app.Ctx, id string) (contract.CostEntry, error) {
	current, err := costByID(c, id)
	if err != nil {
		return contract.CostEntry{}, err
	}
	if !current.ReviewNeeded {
		return costDetail(c, current), nil
	}
	if _, err := db.Update[row.CostEntry](c.DB, db.Set{"review_needed": false, "reviewed_at": c.Instant(), "reviewed_by_user_id": c.UserID()},
		"WHERE id = ? AND review_needed = 1", id); err != nil {
		return contract.CostEntry{}, err
	}
	return GetCost(c, id)
}

// costConflict is a 409 that says which one it is (details.code).
func costConflict(code, message string, details map[string]any) error {
	out := map[string]any{"code": code}
	maps.Copy(out, details)
	return app.Conflict(message).With(out)
}
