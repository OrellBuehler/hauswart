package mcp

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func suggestionID() kind { return str().desc("Suggestion id, from list_finance_suggestions") }

// payloadOf reads the payload of a suggestion as the type its kind has.
func payloadOf[T any](s contract.FinanceSuggestion) (payload T, err error) {
	raw, err := json.Marshal(s.Payload)
	if err == nil {
		err = json.Unmarshal(raw, &payload)
	}
	return payload, err
}

// suggestionRow is one suggestion as the model reads it, and what it is called. Amounts are decimals; the finance
// app's address is only its owner's (the API never sends anybody else's).
func suggestionRow(s contract.FinanceSuggestion) (row, string, error) {
	var status any
	if s.Status != "pending" {
		status = s.Status
	}
	base := row{{"id", s.ID}, {"kind", s.Kind}, {"status", status}, {"acceptedEntityId", s.AcceptedEntityID}}
	switch s.Kind {
	case "asset":
		p, err := payloadOf[contract.AssetSuggestionPayload](s)
		return base.with(entry{"name", p.Name}, entry{"purchaseDate", p.PurchaseDate}, entry{"price", money(p.PriceMinor, p.Currency)},
			entry{"url", p.URL}), p.Name, err
	case "bill_task":
		p, err := payloadOf[contract.BillTaskSuggestionPayload](s)
		var amount any
		if p.AmountMinor != nil {
			amount = money(*p.AmountMinor, p.Currency)
		}
		return base.with(entry{"title", p.Title}, entry{"dueDate", p.DueDate}, entry{"amount", amount}, entry{"url", p.URL}), p.Title, err
	case "link":
		p, err := payloadOf[contract.LinkSuggestionPayload](s)
		t := p.Transaction
		var linked any
		if e := p.Entry; e != nil {
			linked = row{{"id", e.ID}, {"title", e.Title}, {"date", e.Date}, {"amount", money(e.AmountMinor, e.Currency)}, {"book", e.BookName}}
		}
		return base.with(entry{"transaction", t.Title}, entry{"date", t.Date}, entry{"amount", money(t.AmountMinor, t.Currency)},
			entry{"payee", t.Payee}, entry{"entry", linked}, entry{"url", t.URL}), t.Title, err
	}
	p, err := payloadOf[contract.CostSuggestionPayload](s)
	return base.with(entry{"title", p.Title}, entry{"date", p.Date}, entry{"amount", money(p.AmountMinor, p.Currency)},
		entry{"category", p.Category}, entry{"payee", p.Payee}, entry{"origin", p.Source}, entry{"assetId", p.AssetID},
		entry{"url", p.URL}), p.Title, err
}

var listFinanceSuggestions = &tool{
	name:        "list_finance_suggestions",
	title:       "List finance suggestions",
	description: "The token user's own inbox from the connected finance app (private: nobody else's suggestions are ever listed). Four kinds: 'cost' (an expense or refund that could be booked as a cost entry), 'asset' (a purchase that could become a device), 'bill_task' (a bill that could become a payment task) and 'link' (a transaction that looks like a cost entry somebody booked by hand: same amount, within 3 days, similar text, paid by the token's user; accepting it ties that entry to the transaction instead of booking a second one, dismissing it offers the transaction as a normal 'cost'). Default: the ones waiting for a decision (status pending), newest first. Decide with accept_finance_suggestion or dismiss_finance_suggestion; sync_finance fetches new ones.",
	mode:        reading,
	input: fields{
		{"kind", enum(contract.FinanceSuggestionKinds...).opt()},
		{"status", enum(contract.FinanceSuggestionStatuses...).def("pending")},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Kind   *string `json:"kind"`
		Status string  `json:"status"`
		Limit  int64   `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		page, err := get(s, contract.OpFinanceSuggestionsList, query{"kind": in.Kind, "status": in.Status, "limit": in.Limit, "cursor": in.Cursor})
		if err != nil {
			return result{}, err
		}
		suggestions := make([]row, len(page.Items))
		for i, item := range page.Items {
			if suggestions[i], _, err = suggestionRow(item); err != nil {
				return result{}, err
			}
		}
		var kinds []string
		for _, kind := range contract.FinanceSuggestionKinds {
			n := 0
			for _, item := range page.Items {
				if item.Kind == kind {
					n++
				}
			}
			if n > 0 {
				kinds = append(kinds, strconv.Itoa(n)+" "+kind)
			}
		}
		summary := plural(len(page.Items), "suggestion") + " (" + in.Status + ")"
		if len(kinds) > 0 {
			summary += ": " + strings.Join(kinds, ", ")
		}
		return result{
			summary: summary + "." + moreHint(page.NextCursor),
			data:    row{{"suggestions", suggestions}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var acceptFinanceSuggestion = &tool{
	name:        "accept_finance_suggestion",
	title:       "Accept a finance suggestion",
	description: "Turns one of the token user's pending suggestions into what it offers: a cost entry (paid by the token's user, in the default cost book and split as that book says), a device, a payment task for a bill, or, for a 'link', nothing new: the cost entry it names remembers the transaction (no overrides allowed; entity is that entry). Without overrides it is taken exactly as the finance app reported it; an accepted cost is never booked twice. Overrides for a 'cost': title, book (name or id, see list_cost_books), category, notes, asset and room (by name), paidBy, split (ownership, equal or none), participants (members the amount is split equally among), tags (names or ids, see list_cost_tags), deductible (tax relevant books only), countsAsExpense, receiptTaskId (the receipt task you are booking it for, see create_cost). For an 'asset': name, assetKind, room. For a 'bill_task': title. An override of another kind is rejected. Deciding twice is a conflict. Look at list_finance_suggestions first.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"id", suggestionID()},
		{"title", str().trim().opt()},
		{"book", text()},
		{"category", oneOf(contract.CostCategories...).opt()},
		{"notes", markdown()},
		{"asset", text()},
		{"room", text()},
		{"paidBy", text()},
		{"split", enum("ownership", "equal", "none").opt()},
		{"participants", array(str()).min(1).max(20).opt()},
		{"tags", array(str()).max(10).opt()},
		{"deductible", enum(contract.CostDeductibleValues...).opt()},
		{"countsAsExpense", boolean().opt()},
		{"name", str().trim().opt()},
		{"assetKind", enum(contract.AssetKinds...).opt()},
		{"receiptTaskId", receiptTaskIDArg()},
	},
	run: handle(func(s *session, in struct {
		ID              string   `json:"id,omitzero"`
		Title           *string  `json:"title,omitzero"`
		Book            string   `json:"book,omitzero"`
		Category        *string  `json:"category,omitzero"`
		Notes           *string  `json:"notes,omitzero"`
		Asset           string   `json:"asset,omitzero"`
		Room            string   `json:"room,omitzero"`
		PaidBy          string   `json:"paidBy,omitzero"`
		Split           *string  `json:"split,omitzero"`
		Participants    []string `json:"participants,omitzero"`
		Tags            []string `json:"tags,omitzero"`
		Deductible      *string  `json:"deductible,omitzero"`
		CountsAsExpense *bool    `json:"countsAsExpense,omitzero"`
		Name            *string  `json:"name,omitzero"`
		AssetKind       *string  `json:"assetKind,omitzero"`
		ReceiptTaskID   *string  `json:"receiptTaskId,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "id", "asset", "room", "paidBy", "split", "book", "participants", "tags")
		if err != nil {
			return result{}, err
		}
		for _, ref := range []struct {
			key, ref string
			id       func(string) (string, error)
		}{{"assetId", in.Asset, s.assetID}, {"roomId", in.Room, s.roomID}, {"paidByUserId", in.PaidBy, s.resolveUser}, {"bookId", in.Book, s.bookID}} {
			if ref.ref != "" {
				if b[ref.key], err = ref.id(ref.ref); err != nil {
					return result{}, err
				}
			}
		}
		b.set("splitMode", in.Split)
		if in.Participants != nil {
			ids := make([]string, len(in.Participants))
			for i, ref := range in.Participants {
				if ids[i], err = s.resolveUser(ref); err != nil {
					return result{}, err
				}
			}
			b["participantIds"] = ids
			if in.Split == nil {
				b["splitMode"] = "equal"
			}
		}
		tags, err := s.tagIDs(in.Tags)
		if err != nil {
			return result{}, err
		}
		accepted, err := send(s, contract.OpFinanceSuggestionsAccept, b.set("tagIds", tags), in.ID)
		if err != nil {
			return result{}, err
		}
		suggestion, title, err := suggestionRow(accepted.Suggestion)
		if err != nil {
			return result{}, err
		}
		entity := accepted.Entity
		summary := "Accepted \"" + title + "\": "
		if accepted.Suggestion.Kind == "link" {
			summary += "tied it to cost entry " + entity.ID + ", nothing new was booked."
		} else {
			noun := map[string]string{"cost": "cost entry", "asset": "device", "task": "payment task"}[entity.Type]
			summary += "created " + noun + " " + entity.ID + "."
		}
		return result{summary: summary, data: row{{"entity", entity}, {"suggestion", suggestion}}}, nil
	}),
}

var dismissFinanceSuggestion = &tool{
	name:        "dismiss_finance_suggestion",
	title:       "Dismiss a finance suggestion",
	description: "Rejects one of the token user's pending suggestions for good: it is never offered again, even when the finance app changes the item, and this cannot be undone. The exception is a 'link': dismissing it says 'not that entry', so its transaction comes back as a normal 'cost' suggestion. Dismissing one that is dismissed already changes nothing; an accepted one is a conflict.",
	mode:        undoing,
	scopes:      []string{"costs:write"},
	input:       fields{{"id", suggestionID()}},
	run: handle(func(s *session, in struct {
		ID string `json:"id"`
	}) (result, error) {
		dismissed, err := get(s, contract.OpFinanceSuggestionsDismiss, nil, in.ID)
		if err != nil {
			return result{}, err
		}
		suggestion, title, err := suggestionRow(dismissed)
		if err != nil {
			return result{}, err
		}
		return result{summary: "Dismissed \"" + title + "\".", data: suggestion}, nil
	}),
}

// syncStats is what a sync counts, by the names the API reports, in the order the summary lists them: the API
// sends the counts in no order.
var syncStats = []struct {
	name string
	text func(int) string
}{
	{"suggestions", func(n int) string { return plural(n, "new suggestion") }},
	{"linkSuggestions", func(n int) string { return plural(n, "transaction matching an entry made by hand") }},
	{"autoAccepted", func(n int) string { return strconv.Itoa(n) + " booked automatically" }},
	{"assetSuggestions", func(n int) string { return plural(n, "new device suggestion") }},
	{"tasksCreated", func(n int) string { return plural(n, "payment task") + " created" }},
	{"tasksUpdated", func(n int) string { return plural(n, "payment task") + " updated" }},
	{"tasksCompleted", func(n int) string { return plural(n, "payment task") + " completed" }},
	{"tasksReopened", func(n int) string { return plural(n, "payment task") + " reopened" }},
	{"tasksArchived", func(n int) string { return plural(n, "payment task") + " archived" }},
	{"linksWritten", func(n int) string { return plural(n, "link") + " written back" }},
	{"linksRemoved", func(n int) string { return plural(n, "link") + " removed" }},
	{"linksFailed", func(n int) string { return plural(n, "link") + " failed" }},
}

func syncChanges(stats *schema.Obj) (changed []string) {
	for _, stat := range syncStats {
		if n, _ := stats.M[stat.name].(float64); n > 0 {
			changed = append(changed, stat.text(int(n)))
		}
	}
	return changed
}

var syncFinance = &tool{
	name:        "sync_finance",
	title:       "Sync the finance app",
	description: "Runs one sync of the token user's own finance connection now (it also runs on its own every half hour): new transactions and paid invoices become suggestions, open bills become payment tasks, booked costs are linked back. Returns what changed. A finance app that cannot be reached is a normal answer (ok false with an error code), not a tool error; no connection of one's own is not_found. Afterwards use list_finance_suggestions.",
	mode:        updating,
	scopes:      []string{"costs:write"},
	input:       fields{},
	run: handle(func(s *session, _ struct{}) (result, error) {
		answered, err := get(s, contract.Endpoint[contract.None, contract.None, contract.None, jsontext.Value]{Meta: contract.OpFinanceSync.Meta}, nil)
		if err != nil {
			return result{}, err
		}
		sync := objectOf(answered)
		if sync == nil {
			return result{}, mismatch
		}
		var changed []string
		if stats, ok := sync.Get("stats").(*schema.Obj); ok {
			changed = syncChanges(stats)
		}
		list := strings.Join(changed, ", ")
		var summary string
		if ok, _ := sync.Get("ok").(bool); ok {
			if len(changed) == 0 {
				list = "nothing new"
			}
			summary = "Finance sync done: " + list + "."
		} else {
			code, message := "unknown", "no details"
			if failure, ok := sync.Get("error").(*schema.Obj); ok {
				code, _ = failure.Get("code").(string)
				message, _ = failure.Get("message").(string)
			}
			summary = "Finance sync did not finish (" + code + "): " + message
			if len(changed) > 0 {
				summary += " Before it stopped: " + list + "."
			}
		}
		return result{summary: summary, data: row{{"ok", sync.Get("ok")}, {"error", sync.Get("error")}, {"stats", sync.Get("stats")}}}, nil
	}),
}
