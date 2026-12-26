package core

import (
	"regexp"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// A transaction of a finance system and an entry booked by hand may be one and the same purchase. The rule is
// deliberately plain: the same amount (sign included) and currency, dates at most matchDays apart (a bank books a day or
// two later), and titles and payees that share enough of the words of the shorter side.
const (
	matchDays          = 3
	matchMinSimilarity = 0.5
)

var (
	matchUmlauts = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "ß", "ss")
	// Years and house numbers say nothing about who was paid.
	shortNumber = regexp.MustCompile(`^\d{1,4}$`)
	// Fillers and legal forms.
	matchFillers = map[string]bool{
		"ag": true, "gmbh": true, "sa": true, "sarl": true, "ltd": true, "llc": true, "inc": true, "kg": true, "und": true,
		"and": true, "the": true, "der": true, "die": true, "das": true, "fuer": true, "for": true, "von": true, "bei": true,
		"zum": true, "zur": true, "mit": true, "nach": true,
	}
)

// matchTokens is the words of a text that count for a match, umlauts spelled out as banks write them.
func matchTokens(text string) map[string]bool {
	out := map[string]bool{}
	for _, word := range notSlug.Split(withoutMarks(matchUmlauts.Replace(strings.ToLower(text))), -1) {
		if len(word) >= 2 && !shortNumber.MatchString(word) && !matchFillers[word] {
			out[word] = true
		}
	}
	return out
}

// textSimilarity is the share of the words of the shorter text that the other has too, 0 when either has none.
func textSimilarity(a, b string) float64 {
	left, right := matchTokens(a), matchTokens(b)
	smaller := min(len(left), len(right))
	if smaller == 0 {
		return 0
	}
	shared := 0
	for word := range left {
		if right[word] {
			shared++
		}
	}
	return float64(shared) / float64(smaller)
}

// matchSide is what the rule looks at, of an entry and of a transaction alike.
type matchSide struct {
	AmountMinor           int64
	Currency, Date, Title string
	Payee                 *string
}

func entrySide(e row.CostEntry) matchSide {
	return matchSide{e.AmountMinor, e.Currency, e.Date, e.Title, e.Payee}
}

func offerSide(p contract.CostSuggestionPayload) matchSide {
	return matchSide{p.AmountMinor, p.Currency, p.Date, p.Title, p.Payee}
}

func matchSimilarity(a, b matchSide) float64 {
	return textSimilarity(a.Title+" "+or(a.Payee, ""), b.Title+" "+or(b.Payee, ""))
}

func transactionMatchesEntry(entry, transaction matchSide) bool {
	return entry.AmountMinor == transaction.AmountMinor && entry.Currency == transaction.Currency &&
		max(dates.DiffDays(entry.Date, transaction.Date), dates.DiffDays(transaction.Date, entry.Date)) <= matchDays &&
		matchSimilarity(entry, transaction) >= matchMinSimilarity
}

// offersFitting is the waiting cost offers of a person with one amount and currency, dated near a day.
const offersFitting = "WHERE user_id = ? AND kind = 'cost' AND status = 'pending'" +
	" AND json_extract(payload_json, '$.amountMinor') = ? AND json_extract(payload_json, '$.currency') = ?" +
	" AND json_extract(payload_json, '$.date') >= ? AND json_extract(payload_json, '$.date') <= ?"

func offerArgs(userID string, amountMinor int64, currency, date string) []any {
	return []any{userID, amountMinor, currency, dates.AddDays(date, -matchDays), dates.AddDays(date, matchDays)}
}

const linksTo = "kind = 'link' AND status = 'pending' AND json_extract(payload_json, '$.entryId') = "

// findMatchingEntry is the entry a transaction offered to the person most likely is: booked by hand or by a recurring
// cost, paid by them alone, not tied to a finance item nor the target of a waiting link, and alike enough. With several,
// the most similar text wins, then the nearer date, then the entry made first.
func findMatchingEntry(c *app.Ctx, userID string, transaction contract.CostSuggestionPayload) (*row.CostEntry, error) {
	candidates, err := db.List[row.CostEntry](c.DB, "WHERE amount_minor = ? AND currency = ? AND paid_by_user_id = ?"+
		" AND date >= ? AND date <= ? AND source IN ('manual', 'recurring')"+
		" AND provider_ref IS NULL AND provider_connection_id IS NULL"+
		" AND NOT EXISTS (SELECT 1 FROM cost_entry_payers p WHERE p.entry_id = cost_entries.id)"+
		" AND NOT EXISTS (SELECT 1 FROM finance_suggestions WHERE "+linksTo+"cost_entries.id)"+
		" ORDER BY abs(julianday(date) - julianday(?)), created_at, id",
		transaction.AmountMinor, transaction.Currency, userID, dates.AddDays(transaction.Date, -matchDays),
		dates.AddDays(transaction.Date, matchDays), transaction.Date)
	var best *row.CostEntry
	bestScore := 0.0
	for i := range candidates {
		score := matchSimilarity(entrySide(candidates[i]), offerSide(transaction))
		if score >= matchMinSimilarity && score > bestScore {
			best, bestScore = &candidates[i], score
		}
	}
	return best, err
}

// linkWaitingOffer is the other direction: an entry was just booked while its transaction already waited as a cost offer.
// Exactly one fitting offer of the payer becomes a link to the entry, in place; a person still decides. Several are
// ambiguous, and a transaction that has a link row already (turned down or accepted before) is left alone.
func linkWaitingOffer(c *app.Ctx, entry row.CostEntry) (*row.FinanceSuggestion, error) {
	if entry.PaidByUserID == nil || entry.ProviderRef != nil || entry.ProviderConnectionID != nil ||
		(entry.Source != contract.CostSourceManual && entry.Source != contract.CostSourceRecurring) {
		return nil, nil
	}
	payers, err := db.Count[row.CostEntryPayer](c.DB, "WHERE entry_id = ?", entry.ID)
	if err != nil || payers > 0 {
		return nil, err
	}
	waiting, err := db.List[row.FinanceSuggestion](c.DB, offersFitting,
		offerArgs(*entry.PaidByUserID, entry.AmountMinor, entry.Currency, entry.Date)...)
	if err != nil {
		return nil, err
	}
	var hit *row.FinanceSuggestion
	var transaction contract.CostSuggestionPayload
	for _, s := range waiting {
		p, invalid := costPayload(s.Payload)
		if invalid == nil && transactionMatchesEntry(entrySide(entry), offerSide(p)) {
			if hit != nil {
				return nil, nil
			}
			hit, transaction = &s, p
		}
	}
	if hit == nil {
		return nil, nil
	}
	link, err := findSuggestion(c, hit.ConnectionID, contract.FinanceSuggestionKindLink, hit.ProviderRef)
	if err != nil || link != nil {
		return nil, err
	}
	targeted, err := db.Count[row.FinanceSuggestion](c.DB, "WHERE "+linksTo+"?", entry.ID)
	if err != nil || targeted > 0 {
		return nil, err
	}
	return db.UpdateOne[row.FinanceSuggestion](c.DB, db.Set{
		"kind": contract.FinanceSuggestionKindLink, "payload_json": contract.StoredLinkPayload{EntryID: entry.ID, Transaction: transaction},
	}, "WHERE id = ? AND kind = 'cost' AND status = 'pending'", hit.ID)
}

// dismissLink turns a waiting link down and offers its transaction as a cost again: "this is not that entry" does not
// mean "ignore the transaction".
func dismissLink(c *app.Ctx, link row.FinanceSuggestion) error {
	if _, err := db.Update[row.FinanceSuggestion](c.DB, db.Set{"status": contract.FinanceSuggestionStatusDismissed},
		"WHERE id = ?", link.ID); err != nil {
		return err
	}
	offered, err := findSuggestion(c, link.ConnectionID, contract.FinanceSuggestionKindCost, link.ProviderRef)
	if err != nil || offered != nil {
		return err
	}
	p, err := linkPayload(link.Payload)
	if err != nil {
		return err
	}
	_, err = insertSuggestion(c, link.ConnectionID, link.UserID, contract.FinanceSuggestionKindCost, link.ProviderRef,
		p.Transaction, link.BillRefs, contract.FinanceSuggestionStatusPending)
	return err
}

// releaseLinks lets go of every waiting link that points at the entry: it was deleted, or tied to another item.
func releaseLinks(c *app.Ctx, entryID string) error {
	links, err := db.List[row.FinanceSuggestion](c.DB, "WHERE "+linksTo+"?", entryID)
	if err != nil {
		return err
	}
	for _, link := range links {
		if err := dismissLink(c, link); err != nil {
			return err
		}
	}
	return nil
}

func init() { OnCostEntryDeleted.On(releaseLinks) }

// acceptLink makes the entry remember the transaction, so it is never booked twice and the finance app gets its
// back-link. It must still be the entry it was offered for. The address of the item in the finance app is kept only on an
// entry its owner made, since only its maker sees it.
func acceptLink(c *app.Ctx, s row.FinanceSuggestion) (entryID string, err error) {
	p, err := linkPayload(s.Payload)
	if err != nil {
		return "", err
	}
	entry, err := db.Get[row.CostEntry](c.DB, p.EntryID)
	switch {
	case err != nil:
		return "", err
	case entry == nil:
		return "", app.Conflict("The cost entry was deleted; dismiss this suggestion to get the transaction back as a cost")
	case entry.ProviderRef != nil || entry.ProviderConnectionID != nil:
		return "", costConflict(contract.CostConflictCodeEntryTied, "This cost entry is tied to a finance item already", nil)
	case entry.AmountMinor != p.Transaction.AmountMinor || entry.Currency != p.Transaction.Currency:
		return "", app.Conflict("The amount of the cost entry changed and no longer matches the transaction; dismiss this suggestion to get the transaction back as a cost")
	}
	var url *string
	if same(entry.CreatedBy, &s.UserID) {
		url = p.Transaction.URL
	}
	err = c.Tx(func() error {
		if _, err := db.Update[row.CostEntry](c.DB, db.Set{
			"provider_connection_id": s.ConnectionID, "provider_ref": s.ProviderRef, "provider_url": url,
			"provider_link_id": nil, "link_synced_at": nil,
		}, "WHERE id = ?", entry.ID); err != nil {
			return err
		}
		return markAccepted(c, s.ID, entry.ID)
	})
	if db.IsUnique(err) {
		return "", costConflict(contract.CostConflictCodeSuggestionDecided, "This item of the finance provider is already booked", nil)
	}
	if err != nil {
		return "", err
	}
	return entry.ID, OnFinanceLinksPending.Emit(c, s.ConnectionID)
}

// TiedOrigin is where a cost entry came from.
type TiedOrigin struct {
	ConnectionID string
	Ref          string
	URL          *string
}

// claimSuggestion checks that the person's suggestion can be tied to an entry with these facts, and answers what the
// entry then remembers. Nothing is written: the caller books the entry and calls tieSuggestion, in one transaction.
func claimSuggestion(c *app.Ctx, userID *string, suggestionID string, amountMinor int64, currency string, createdBy *string) (tied TiedOrigin, err error) {
	if userID == nil {
		return tied, app.NotFound("Suggestion")
	}
	s, err := ownSuggestion(c, *userID, suggestionID)
	switch {
	case err != nil:
		return tied, err
	case s.Kind != contract.FinanceSuggestionKindCost:
		return tied, app.InvalidField("financeSuggestionId", "Only a suggestion of a cost can be tied to a cost entry")
	case s.Status != contract.FinanceSuggestionStatusPending:
		return tied, suggestionDecided(s.Status)
	}
	p, err := costPayload(s.Payload)
	if err != nil {
		return tied, err
	}
	if p.AmountMinor != amountMinor || p.Currency != currency {
		return tied, app.InvalidField("financeSuggestionId", "The amount or currency of the entry differs from the transaction's")
	}
	tied = TiedOrigin{ConnectionID: s.ConnectionID, Ref: s.ProviderRef}
	if same(createdBy, &s.UserID) {
		tied.URL = p.URL
	}
	return tied, nil
}

// isTiedTo: the person's suggestion was already accepted for exactly this entry (a repeated request).
func isTiedTo(c *app.Ctx, userID, suggestionID, entryID string) (bool, error) {
	n, err := db.Count[row.FinanceSuggestion](c.DB, "WHERE id = ? AND user_id = ? AND status = 'accepted' AND accepted_entity_id = ?",
		suggestionID, userID, entryID)
	return n > 0, err
}

// tieSuggestion marks the suggestion as booked as this entry and lets other links to the entry go. One that was decided
// since claimSuggestion looked at it is a 409 and, in the caller's transaction, rolls the entry back with it.
func tieSuggestion(c *app.Ctx, suggestionID, entryID string) error {
	tied, err := db.Update[row.FinanceSuggestion](c.DB,
		db.Set{"status": contract.FinanceSuggestionStatusAccepted, "accepted_entity_id": entryID},
		"WHERE id = ? AND status = 'pending'", suggestionID)
	if err != nil {
		return err
	}
	if len(tied) != 1 {
		return costConflict(contract.CostConflictCodeSuggestionDecided, "This suggestion was decided meanwhile", nil)
	}
	return releaseLinks(c, entryID)
}

// linkedEntries is the entries link suggestions point at, as they are now; one that was deleted has no key.
func linkedEntries(c *app.Ctx, ids []string) (map[string]*contract.FinanceLinkedEntry, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	entries, err := db.Query[contract.FinanceLinkedEntry](c.DB,
		"SELECT e.id, e.title, e.date, e.amount_minor, e.currency, e.payee, e.book_id, b.name FROM cost_entries e"+
			" JOIN cost_books b ON b.id = e.book_id WHERE e.id IN (?)", db.In(ids))
	out := make(map[string]*contract.FinanceLinkedEntry, len(entries))
	for i := range entries {
		out[entries[i].ID] = &entries[i]
	}
	return out, err
}
