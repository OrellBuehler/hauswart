package core

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// A finance suggestion is what a finance provider offers one person: a cost, an asset, a bill task, or a link of a
// transaction to an entry booked by hand. Only that person sees it.

// SuggestionInput is what a provider found for one person.
type SuggestionInput struct {
	ConnectionID, UserID, Kind, ProviderRef string
	Payload                                 any
	BillRefs                                []string
	// Status is pending when it is "".
	Status string
}

const suggestionColumn = "finance suggestion"

func costPayload(raw jsontext.Value) (contract.CostSuggestionPayload, error) {
	return schema.Stored[contract.CostSuggestionPayload](contract.CostSuggestionPayloadSchema, raw, suggestionColumn)
}

func linkPayload(raw jsontext.Value) (contract.StoredLinkPayload, error) {
	return schema.Stored[contract.StoredLinkPayload](contract.StoredLinkPayloadSchema, raw, suggestionColumn)
}

func findSuggestion(c *app.Ctx, connectionID, kind, providerRef string) (*row.FinanceSuggestion, error) {
	return db.Find[row.FinanceSuggestion](c.DB, "WHERE connection_id = ? AND kind = ? AND provider_ref = ?",
		connectionID, kind, providerRef)
}

// ownSuggestion is one of the person's suggestions; another person's is a 404 like a missing one.
func ownSuggestion(c *app.Ctx, userID, id string) (row.FinanceSuggestion, error) {
	s, err := db.Find[row.FinanceSuggestion](c.DB, "WHERE id = ? AND user_id = ?", id, userID)
	if err != nil || s == nil {
		return row.FinanceSuggestion{}, orNotFound(err, "Suggestion")
	}
	return *s, nil
}

func suggestionDecided(status string) error {
	message := "This suggestion was dismissed"
	if status == contract.FinanceSuggestionStatusAccepted {
		message = "This suggestion was accepted already"
	}
	return costConflict(contract.CostConflictCodeSuggestionDecided, message, nil)
}

func markAccepted(c *app.Ctx, id, entityID string) error {
	_, err := db.Update[row.FinanceSuggestion](c.DB,
		db.Set{"status": contract.FinanceSuggestionStatusAccepted, "accepted_entity_id": entityID}, "WHERE id = ?", id)
	return err
}

func insertSuggestion(c *app.Ctx, connectionID, userID, kind, providerRef string, payload any, billRefs []string, status string) (row.FinanceSuggestion, error) {
	return db.Insert[row.FinanceSuggestion](c.DB, db.Set{
		"connection_id": connectionID, "user_id": userID, "kind": kind, "provider_ref": providerRef,
		"payload_json": payload, "bill_refs_json": append([]string{}, billRefs...), "status": status,
	})
}

// sameJSON: two payloads say the same, however their keys are ordered.
func sameJSON(a, b jsontext.Value) bool {
	a, b = a.Clone(), b.Clone()
	return a.Canonicalize() == nil && b.Canonicalize() == nil && bytes.Equal(a, b)
}

// refreshSuggestion gives a waiting suggestion what the provider reports now. When nothing differs nothing is written,
// so the inbox does not read as changed after every sync.
func refreshSuggestion(c *app.Ctx, s *row.FinanceSuggestion, payload jsontext.Value, billRefs []string) error {
	if sameJSON(s.Payload, payload) && slices.Equal(s.BillRefs, billRefs) {
		return nil
	}
	updated, err := db.UpdateOne[row.FinanceSuggestion](c.DB,
		db.Set{"payload_json": payload, "bill_refs_json": append([]string{}, billRefs...)}, "WHERE id = ?", s.ID)
	if err == nil && updated != nil {
		*s = *updated
	}
	return err
}

// RecordSuggestion records what a provider offers one person. A new item becomes pending; an item seen before keeps its
// status, and only a pending one takes the fresh payload. A new pending cost that looks like an entry booked by hand
// becomes a link to that entry instead, so that accepting it books nothing twice; an item that is a link stays one.
func RecordSuggestion(c *app.Ctx, in SuggestionInput) (s row.FinanceSuggestion, created bool, err error) {
	raw, err := json.Marshal(in.Payload, json.Deterministic(true))
	if err != nil {
		return s, false, err
	}
	status := in.Status
	if status == "" {
		status = contract.FinanceSuggestionStatusPending
	}
	err = c.Tx(func() error {
		existing, err := findSuggestion(c, in.ConnectionID, in.Kind, in.ProviderRef)
		if err != nil {
			return err
		}
		if existing != nil {
			s = *existing
			if s.Status != contract.FinanceSuggestionStatusPending {
				return nil
			}
			return refreshSuggestion(c, &s, raw, in.BillRefs)
		}
		kind, payload := in.Kind, any(jsontext.Value(raw))
		if kind == contract.FinanceSuggestionKindCost {
			link, err := findSuggestion(c, in.ConnectionID, contract.FinanceSuggestionKindLink, in.ProviderRef)
			if err != nil {
				return err
			}
			if link != nil {
				s = *link
				return refreshLink(c, &s, raw, in.BillRefs)
			}
			if offer, invalid := costPayload(raw); invalid == nil && status == contract.FinanceSuggestionStatusPending {
				entry, err := findMatchingEntry(c, in.UserID, offer)
				if err != nil {
					return err
				}
				if entry != nil {
					kind, payload = contract.FinanceSuggestionKindLink, contract.StoredLinkPayload{EntryID: entry.ID, Transaction: offer}
				}
			}
		}
		created = true
		s, err = insertSuggestion(c, in.ConnectionID, in.UserID, kind, in.ProviderRef, payload, in.BillRefs, status)
		return err
	})
	return s, created, err
}

// refreshLink gives a waiting link the transaction as the provider reports it now; a decided one stays as it is.
func refreshLink(c *app.Ctx, link *row.FinanceSuggestion, offer jsontext.Value, billRefs []string) error {
	transaction, invalid := costPayload(offer)
	if link.Status != contract.FinanceSuggestionStatusPending || invalid != nil {
		return nil
	}
	stored, err := linkPayload(link.Payload)
	if err != nil {
		return err
	}
	next, err := json.Marshal(contract.StoredLinkPayload{EntryID: stored.EntryID, Transaction: transaction})
	if err != nil {
		return err
	}
	return refreshSuggestion(c, link, next, billRefs)
}

// SuggestionsCoveringBill is the cost suggestions (any status) of the connection that name this bill as settled by them,
// and the links of transactions that do (a dismissed link was replaced by a cost suggestion).
func SuggestionsCoveringBill(c *app.Ctx, connectionID, billRef string) ([]row.FinanceSuggestion, error) {
	return db.List[row.FinanceSuggestion](c.DB, "WHERE connection_id = ?"+
		" AND (kind = 'cost' OR (kind = 'link' AND status <> 'dismissed'))"+
		" AND EXISTS (SELECT 1 FROM json_each(bill_refs_json) WHERE json_each.value = ?)", connectionID, billRef)
}

// DiscardSuggestion drops a pending suggestion that another one made redundant.
func DiscardSuggestion(c *app.Ctx, id string) error {
	_, err := db.Delete[row.FinanceSuggestion](c.DB, "WHERE id = ? AND status = 'pending'", id)
	return err
}

// wireSuggestions is the API form of suggestions. A book offered with a cost that is archived or gone since is shown as
// no book, so a client never preselects one it cannot book into; the entries the links point at are shown as they are now.
func wireSuggestions(c *app.Ctx, rows []row.FinanceSuggestion) ([]contract.FinanceSuggestion, error) {
	open, err := OpenCostBookIDs(c)
	if err != nil {
		return nil, err
	}
	offered := func(p *contract.CostSuggestionPayload) {
		if p.BookID != nil && !open[*p.BookID] {
			p.BookID = nil
		}
	}
	out := make([]contract.FinanceSuggestion, len(rows))
	var linked []string
	for i, s := range rows {
		out[i] = wire[contract.FinanceSuggestion](s, "Payload")
		switch s.Kind {
		case contract.FinanceSuggestionKindCost:
			p, err := costPayload(s.Payload)
			if err != nil {
				return nil, err
			}
			offered(&p)
			out[i].Payload = p
		case contract.FinanceSuggestionKindAsset:
			out[i].Payload, err = schema.Stored[contract.AssetSuggestionPayload](contract.AssetSuggestionPayloadSchema, s.Payload, suggestionColumn)
		case contract.FinanceSuggestionKindBillTask:
			out[i].Payload, err = schema.Stored[contract.BillTaskSuggestionPayload](contract.BillTaskSuggestionPayloadSchema, s.Payload, suggestionColumn)
		case contract.FinanceSuggestionKindLink:
			p, err := linkPayload(s.Payload)
			if err != nil {
				return nil, err
			}
			offered(&p.Transaction)
			linked = append(linked, p.EntryID)
			out[i].Payload = contract.LinkSuggestionPayload{EntryID: p.EntryID, Transaction: p.Transaction}
		default:
			err = fmt.Errorf("unknown %s kind %q", suggestionColumn, s.Kind)
		}
		if err != nil {
			return nil, err
		}
	}
	entries, err := linkedEntries(c, linked)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if p, ok := out[i].Payload.(contract.LinkSuggestionPayload); ok {
			p.Entry = entries[p.EntryID]
			out[i].Payload = p
		}
	}
	return out, nil
}

func wireSuggestion(c *app.Ctx, userID, id string) (contract.FinanceSuggestion, error) {
	s, err := ownSuggestion(c, userID, id)
	if err != nil {
		return contract.FinanceSuggestion{}, err
	}
	out, err := wireSuggestions(c, []row.FinanceSuggestion{s})
	if err != nil {
		return contract.FinanceSuggestion{}, err
	}
	return out[0], nil
}

type suggestionCursor struct {
	T  int64  `json:"t"`
	ID string `json:"id"`
}

// ListFinanceSuggestions is the caller's own suggestions, newest first.
func ListFinanceSuggestions(c *app.Ctx, q contract.ListFinanceSuggestionsQuery) (out contract.Page[contract.FinanceSuggestion], err error) {
	var f db.Filter
	f.Add("user_id = ?", c.User.ID)
	f.Add("status = ?", q.Status)
	if q.Kind != nil {
		f.Add("kind = ?", *q.Kind)
	}
	if cursor := filled(q.Cursor); cursor != nil {
		at, err := app.DecodeCursor[suggestionCursor](*cursor)
		if err != nil {
			return out, err
		}
		f.Add("created_at < ? OR (created_at = ? AND id < ?)", at.T, at.T, at.ID)
	}
	rows, err := db.List[row.FinanceSuggestion](c.DB, f.Where()+" ORDER BY created_at DESC, id DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	rows, out.NextCursor = app.PageOf(rows, q.Limit, func(s row.FinanceSuggestion) any {
		return suggestionCursor{int64(s.CreatedAt), s.ID}
	})
	out.Items, err = wireSuggestions(c, rows)
	return out, err
}

func countPendingSuggestions(c *app.Ctx, userID string) (int64, error) {
	return db.Count[row.FinanceSuggestion](c.DB, "WHERE user_id = ? AND status = 'pending'", userID)
}

// FinanceMatches is the caller's waiting cost offers that could be the entry being typed, nearest date first, then the
// newest offer.
func FinanceMatches(c *app.Ctx, q contract.FinanceMatchesQuery) (out contract.FinanceMatchesResponse, err error) {
	currency := filled(q.Currency)
	if currency == nil {
		household, err := GetHousehold(c)
		if err != nil {
			return out, err
		}
		currency = &household.Currency
	}
	rows, err := db.List[row.FinanceSuggestion](c.DB, offersFitting+
		" ORDER BY abs(julianday(json_extract(payload_json, '$.date')) - julianday(?)), created_at DESC, id DESC LIMIT 20",
		append(offerArgs(c.User.ID, q.AmountMinor, *currency, q.Date), q.Date)...)
	if err != nil {
		return out, err
	}
	wired, err := wireSuggestions(c, rows)
	if err != nil {
		return out, err
	}
	out.Items = make([]contract.FinanceMatchesResponseItem, len(wired))
	for i, s := range wired {
		out.Items[i] = contract.FinanceMatchesResponseItem{ID: s.ID, Status: s.Status, AcceptedEntityID: s.AcceptedEntityID,
			CreatedAt: s.CreatedAt, UpdatedAt: s.UpdatedAt, Kind: s.Kind, Payload: s.Payload.(contract.CostSuggestionPayload)}
	}
	return out, nil
}

// DismissFinanceSuggestion turns one of the caller's suggestions down; a dismissed one stays as it is.
func DismissFinanceSuggestion(c *app.Ctx, id string) (contract.FinanceSuggestion, error) {
	var none contract.FinanceSuggestion
	s, err := ownSuggestion(c, c.User.ID, id)
	if err != nil {
		return none, err
	}
	switch {
	case s.Status == contract.FinanceSuggestionStatusAccepted:
		return none, suggestionDecided(s.Status)
	case s.Status == contract.FinanceSuggestionStatusDismissed:
	case s.Kind == contract.FinanceSuggestionKindLink:
		err = c.Tx(func() error { return dismissLink(c, s) })
	default:
		_, err = db.Update[row.FinanceSuggestion](c.DB, db.Set{"status": contract.FinanceSuggestionStatusDismissed}, "WHERE id = ?", id)
	}
	if err != nil {
		return none, err
	}
	return wireSuggestion(c, c.User.ID, id)
}

// overrides is what an accept request of each kind of suggestion may name.
var overrides = map[string][]string{
	contract.FinanceSuggestionKindCost: {"title", "bookId", "category", "notes", "assetId", "roomId", "defectId", "serviceLogId",
		"paidByUserId", "splitMode", "shares", "participantIds", "countsAsExpense", "deductible", "tagIds", "receiptTaskId"},
	contract.FinanceSuggestionKindAsset:    {"name", "assetKind", "roomId"},
	contract.FinanceSuggestionKindBillTask: {"title"},
}

func assertOverrides(kind string, body contract.AcceptFinanceSuggestionRequest) error {
	v := reflect.ValueOf(body)
	for i := range v.NumField() {
		name, _, _ := strings.Cut(v.Type().Field(i).Tag.Get("json"), ",")
		if !v.Field(i).IsZero() && !slices.Contains(overrides[kind], name) {
			return app.InvalidField(name, "Not applicable to a "+kind+" suggestion")
		}
	}
	return nil
}

// AcceptedSuggestion is a suggestion that was accepted and what it became.
type AcceptedSuggestion struct {
	Row row.FinanceSuggestion
	// Type is cost, asset or task.
	Type, ID string
}

// AcceptSuggestion turns the person's pending suggestion into what it offers: a cost entry booked with the transaction as
// its origin (so it is never booked twice), an asset, a bill task, or the tie of an entry to its transaction.
func AcceptSuggestion(c *app.Ctx, userID, id string, body contract.AcceptFinanceSuggestionRequest) (out AcceptedSuggestion, err error) {
	s, err := ownSuggestion(c, userID, id)
	if err != nil {
		return out, err
	}
	if s.Status != contract.FinanceSuggestionStatusPending {
		return out, suggestionDecided(s.Status)
	}
	if err := assertOverrides(s.Kind, body); err != nil {
		return out, err
	}
	switch s.Kind {
	case contract.FinanceSuggestionKindLink:
		out.Type = "cost"
		out.ID, err = acceptLink(c, s)
	case contract.FinanceSuggestionKindBillTask:
		out.Type = "task"
		out.ID, err = acceptBillTask(c, s, body)
	case contract.FinanceSuggestionKindAsset:
		out.Type = "asset"
		out.ID, err = acceptAsset(c, s, body)
	default:
		out.Type = "cost"
		out.ID, err = acceptCost(c, s, body)
	}
	if err != nil {
		return AcceptedSuggestion{}, err
	}
	out.Row, err = ownSuggestion(c, userID, id)
	return out, err
}

// AcceptFinanceSuggestion is AcceptSuggestion for the caller.
func AcceptFinanceSuggestion(c *app.Ctx, id string, body contract.AcceptFinanceSuggestionRequest) (out contract.FinanceSuggestionAccepted, err error) {
	accepted, err := AcceptSuggestion(c, c.User.ID, id, body)
	if err != nil {
		return out, err
	}
	out.Entity = contract.FinanceSuggestionAcceptedEntity{Type: accepted.Type, ID: accepted.ID}
	out.Suggestion, err = wireSuggestion(c, c.User.ID, id)
	return out, err
}

func acceptBillTask(c *app.Ctx, s row.FinanceSuggestion, body contract.AcceptFinanceSuggestionRequest) (string, error) {
	p, err := schema.Stored[contract.BillTaskSuggestionPayload](contract.BillTaskSuggestionPayloadSchema, s.Payload, suggestionColumn)
	if err != nil {
		return "", err
	}
	connection, err := db.Get[row.Connection](c.DB, s.ConnectionID)
	if err != nil || connection == nil {
		return "", orNotFound(err, "Connection")
	}
	status := "open"
	if p.DueDate < c.Today {
		status = "overdue"
	}
	_, taskID, err := UpsertFinanceBillTask(c, BillTaskInput{
		ConnectionID: s.ConnectionID, Kind: connection.Kind, OwnerID: s.UserID, BillID: s.ProviderRef,
		Title: or(body.Title, p.Title), DueDate: p.DueDate, Status: status,
		AmountMinor: p.AmountMinor, Currency: p.Currency, URL: p.URL,
	})
	if err != nil {
		return "", err
	}
	if taskID == nil {
		return "", app.Conflict("The task cannot be created")
	}
	return *taskID, markAccepted(c, s.ID, *taskID)
}

// assetSource is assets.externalSource of assets created from a suggestion of a transaction.
const assetSource = "finance_transaction"

func acceptAsset(c *app.Ctx, s row.FinanceSuggestion, body contract.AcceptFinanceSuggestionRequest) (assetID string, err error) {
	p, err := schema.Stored[contract.AssetSuggestionPayload](contract.AssetSuggestionPayloadSchema, s.Payload, suggestionColumn)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(map[string]any{
		"kind": or(body.AssetKind, contract.AssetKindDevice), "name": or(body.Name, p.Name), "roomId": body.RoomID.V,
		"purchaseDate": p.PurchaseDate, "externalSource": assetSource, "externalRef": s.ConnectionID + ":" + s.ProviderRef,
	})
	if err != nil {
		return "", err
	}
	value, err := schema.ParseJSON(raw)
	if err != nil {
		return "", err
	}
	in, issues, err := schema.ParseInto[contract.CreateAssetRequest](contract.CreateAssetRequestSchema, value)
	if err != nil {
		return "", err
	}
	// The name a provider offers may be longer than an asset's; TypeScript answers that as an unexpected error too.
	if len(issues) > 0 {
		return "", fmt.Errorf("the asset of a suggestion is invalid: %v", issues[0].Path)
	}
	err = c.Tx(func() error {
		asset, err := createAsset(c, in)
		if err != nil {
			return err
		}
		assetID = asset.ID
		if err := attachAssetToCost(c, s, assetID); err != nil {
			return err
		}
		return markAccepted(c, s.ID, assetID)
	})
	return assetID, err
}

// attachAssetToCost: the asset of a purchase belongs to the cost of the same transaction. A pending cost suggestion
// offers it as default, a booked entry gets it.
func attachAssetToCost(c *app.Ctx, s row.FinanceSuggestion, assetID string) error {
	cost, err := findSuggestion(c, s.ConnectionID, contract.FinanceSuggestionKindCost, s.ProviderRef)
	if err != nil || cost == nil {
		return err
	}
	switch {
	case cost.Status == contract.FinanceSuggestionStatusPending:
		_, err = c.DB.Exec("UPDATE finance_suggestions SET payload_json = json_set(payload_json, '$.assetId', ?), updated_at = ? WHERE id = ?",
			assetID, c.Instant(), cost.ID)
		return err
	case cost.Status == contract.FinanceSuggestionStatusAccepted && cost.AcceptedEntityID != nil:
		entry, err := db.Get[row.CostEntry](c.DB, *cost.AcceptedEntityID)
		if err != nil || entry == nil || entry.AssetID != nil {
			return err
		}
		_, err = UpdateCost(c, entry.ID, contract.UpdateCostRequest{AssetID: schema.Some(assetID)}, nil)
		return err
	}
	return nil
}

// acceptCost books the transaction: the provider's facts, the person as payer, in the book the body names, else the one
// offered with the suggestion while it is open, else the default book, split as that book or the body says.
func acceptCost(c *app.Ctx, s row.FinanceSuggestion, body contract.AcceptFinanceSuggestionRequest) (entryID string, err error) {
	p, err := costPayload(s.Payload)
	if err != nil {
		return "", err
	}
	in := contract.CreateCostRequest{
		Date: &p.Date, Title: or(body.Title, p.Title), AmountMinor: p.AmountMinor, Currency: &p.Currency,
		Category: or(body.Category, p.Category), AssetID: body.AssetID, RoomID: body.RoomID, DefectID: body.DefectID,
		ServiceLogID: body.ServiceLogID, Payee: schema.Opt[string]{Set: true, V: p.Payee}, Notes: body.Notes,
		PaidByUserID: body.PaidByUserID, SplitMode: body.SplitMode, ParticipantIDs: body.ParticipantIDs,
		CountsAsExpense: body.CountsAsExpense, Deductible: or(body.Deductible, contract.CostDeductibleUnknown),
		TagIDs: body.TagIDs, ReceiptTaskID: body.ReceiptTaskID,
	}
	if !in.AssetID.Set {
		in.AssetID = schema.Opt[string]{Set: true, V: p.AssetID}
	}
	if !in.PaidByUserID.Set {
		in.PaidByUserID = schema.Some(s.UserID)
	}
	if body.Shares != nil {
		in.Shares = mapSlice(body.Shares, func(share contract.CostShareInput) contract.CostPersonShareInput {
			return contract.CostPersonShareInput{UserID: &share.UserID, ShareBps: share.ShareBps}
		})
	}
	err = c.Tx(func() error {
		offered, err := OpenCostBookID(c, p.BookID)
		if err != nil {
			return err
		}
		if in.BookID = body.BookID; in.BookID == nil {
			in.BookID = offered
		}
		entryID, err = insertCost(c, NewCost{CreateCostRequest: in, CreatedBy: &s.UserID, Origin: &CostOrigin{
			Source: p.Source, TiedOrigin: TiedOrigin{ConnectionID: s.ConnectionID, Ref: s.ProviderRef, URL: p.URL},
		}})
		if err != nil {
			return err
		}
		return markAccepted(c, s.ID, entryID)
	})
	return entryID, err
}

// SyncFinance runs the sync of the caller's first finance connection that is switched on.
func SyncFinance(ctx context.Context, c *app.Ctx) (contract.FinanceSync, error) {
	for _, provider := range FinanceProviders.All() {
		connection, err := ConnectionOf(c, provider.Kind, &c.User.ID)
		if err != nil {
			return contract.FinanceSync{}, err
		}
		if connection == nil || !connection.Enabled {
			continue
		}
		result, err := provider.Sync(ctx, c, *connection)
		if err != nil {
			return contract.FinanceSync{}, err
		}
		out := contract.FinanceSync{Ok: result.OK, Stats: result.Stats}
		if result.Error != nil {
			out.Error = &contract.FinanceSyncError{Code: result.Error.Code, Message: result.Error.Message}
		}
		return out, nil
	}
	return contract.FinanceSync{}, app.NotFound("Finance connection")
}
