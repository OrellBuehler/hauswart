package core

import (
	"fmt"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Who bears a cost entry and who paid it: what a request says, checked against the roster of the book, and the rows it
// is stored in.

// splitRequest is what a request says about the split besides its mode.
type splitRequest struct {
	shares                                []contract.CostPersonShareInput
	shareAmounts                          []contract.CostShareAmountInput
	participantIDs, outsideParticipantIDs []string
}

func (s splitRequest) narrowed() bool {
	return s.participantIDs != nil || s.outsideParticipantIDs != nil
}

// participantField names the field of a request that narrows an equal split.
func (s splitRequest) participantField() string {
	if s.participantIDs != nil {
		return "participantIds"
	}
	return "outsideParticipantIds"
}

// resolveSplit is the frozen shares of a split among the people of the book. participantIds and outsideParticipantIds
// narrow an equal split, shares (percent) and shareAmounts (exact parts) belong to a custom one. keep are the people
// the entry has already, who may stay named although archived.
func resolveSplit(r roster, mode string, s splitRequest, amount int64, keep map[string]bool) ([]money.Share, error) {
	custom := mode == contract.CostSplitModeCustom
	switch {
	case s.shares != nil && s.shareAmounts != nil:
		return nil, app.InvalidField("shareAmounts", "Give either shares or share amounts, not both")
	case mode == contract.CostSplitModeOwnership && r.group:
		return nil, app.InvalidField("splitMode", "A cost book with people outside the household has no ownership split: use equal, custom or none")
	case custom && s.shares == nil && s.shareAmounts == nil:
		return nil, app.InvalidField("shares", "Shares or share amounts are required for a custom split")
	case custom && s.narrowed():
		return nil, app.InvalidField(s.participantField(), "Participants are only allowed for an equal split")
	case custom && s.shareAmounts != nil:
		return validateShareAmounts(r, s.shareAmounts, amount, keep)
	case custom:
		return validateCustomShares(r, s.shares, keep)
	case s.shares != nil:
		return nil, app.InvalidField("shares", "Shares are only allowed for a custom split")
	case s.shareAmounts != nil:
		return nil, app.InvalidField("shareAmounts", "Share amounts are only allowed for a custom split")
	case s.narrowed() && mode != contract.CostSplitModeEqual:
		return nil, app.InvalidField(s.participantField(), "Participants are only allowed for an equal split")
	case s.narrowed():
		people, err := validateParticipants(r, s.participantIDs, s.outsideParticipantIDs, keep)
		return money.SharesFor(contract.CostSplitModeEqual, people), err
	}
	return money.SharesFor(mode, r.active()), nil
}

// validateCustomShares checks shares in basis points: people of the book, each once, adding up to 100%.
func validateCustomShares(r roster, shares []contract.CostPersonShareInput, keep map[string]bool) ([]money.Share, error) {
	seen := map[string]bool{}
	out := []money.Share{}
	sum := int64(0)
	for _, s := range shares {
		person, err := requirePerson(r, refOf(s.UserID, s.ParticipantID), "shares",
			personWords{notAMember: "A person in the shares does not exist"}, keep)
		if err != nil {
			return nil, err
		}
		if seen[person.ID] {
			return nil, app.InvalidField("shares", "A person appears twice in the shares")
		}
		seen[person.ID] = true
		sum += s.ShareBps
		out = append(out, money.Share{UserID: person.ID, Outside: person.Outside, ShareBPS: s.ShareBps})
	}
	if sum != contract.ShareBpsTotal {
		return nil, app.InvalidField("shares", fmt.Sprintf("The shares must add up to %d basis points (100%%), got %d", contract.ShareBpsTotal, sum))
	}
	slices.SortFunc(out, func(a, b money.Share) int { return strings.Compare(a.UserID, b.UserID) })
	return out, nil
}

// personAmounts checks the amounts named for people: people of the book, each once, positive, adding up to the
// absolute amount of the entry.
type personAmounts struct {
	field, notAMember, twice, positive, sum string
}

var (
	shareAmountWords = personAmounts{"shareAmounts", "A person in the share amounts is not a member of the household",
		"A person appears twice in the share amounts", "A share amount must be a positive whole number of minor units",
		"The share amounts must add up to the amount of the entry (%d minor units), got %d"}
	payerWords = personAmounts{"payers", "A payer is not a member of the household", "A person appears twice in the payers",
		"A payer's amount must be a positive whole number of minor units",
		"The payers must add up to the amount of the entry (%d minor units), got %d"}
)

func (w personAmounts) check(r roster, named []contract.CostShareAmountInput, amount int64, keep map[string]bool) ([]money.PersonAmount, error) {
	seen := map[string]bool{}
	out := []money.PersonAmount{}
	sum := int64(0)
	for _, a := range named {
		person, err := requirePerson(r, refOf(a.UserID, a.ParticipantID), w.field, personWords{notAMember: w.notAMember}, keep)
		if err != nil {
			return nil, err
		}
		if seen[person.ID] {
			return nil, app.InvalidField(w.field, w.twice)
		}
		if a.AmountMinor <= 0 {
			return nil, app.InvalidField(w.field, w.positive)
		}
		seen[person.ID] = true
		sum += a.AmountMinor
		out = append(out, money.PersonAmount{UserID: person.ID, Outside: person.Outside, AmountMinor: a.AmountMinor})
	}
	if total := max(amount, -amount); sum != total {
		return nil, app.InvalidField(w.field, fmt.Sprintf(w.sum, total, sum))
	}
	slices.SortFunc(out, func(a, b money.PersonAmount) int { return strings.Compare(a.UserID, b.UserID) })
	return out, nil
}

// validateShareAmounts checks the exact parts of a custom split and answers the shares to freeze.
func validateShareAmounts(r roster, amounts []contract.CostShareAmountInput, amount int64, keep map[string]bool) ([]money.Share, error) {
	parts, err := shareAmountWords.check(r, amounts, amount, keep)
	if err != nil {
		return nil, err
	}
	return money.SharesFromAmounts(parts), nil
}

// validateParticipants is the people an equal split is narrowed to.
func validateParticipants(r roster, ids, outsideIDs []string, keep map[string]bool) ([]money.Person, error) {
	seen := map[string]bool{}
	out := []money.Person{}
	words := personWords{"A participant is not a member of the household", "A participant is not a person of this cost book"}
	for _, list := range []struct {
		field   string
		ids     []string
		outside bool
	}{{"participantIds", ids, false}, {"outsideParticipantIds", outsideIDs, true}} {
		for _, id := range list.ids {
			person, err := requirePerson(r, personRef{id, list.outside}, list.field, words, keep)
			if err != nil {
				return nil, err
			}
			if seen[person.ID] {
				return nil, app.InvalidField(list.field, "A participant appears twice in the list")
			}
			seen[person.ID] = true
			out = append(out, person.Person)
		}
	}
	return out, nil
}

// payerRequest is what a request says about who paid: paidByUserId (a member, or null for nobody) and
// paidByParticipantId (a person outside the household) name one who paid all of it, payers each with what they paid.
type payerRequest struct {
	paidByUserID        schema.Opt[string]
	paidByParticipantID *string
	payers              []contract.CostShareAmountInput
}

// resolvePayers is who paid, as the request says it; given is false when it says nothing.
func resolvePayers(r roster, q payerRequest, amount int64, keep map[string]bool) (payers []money.PersonAmount, given bool, err error) {
	user := q.paidByUserID
	switch {
	case q.payers != nil && (user.Set || q.paidByParticipantID != nil):
		return nil, false, app.InvalidField("payers", "Give either payers or paidByUserId / paidByParticipantId, not both")
	case q.payers != nil:
		payers, err = payerWords.check(r, q.payers, amount, keep)
		return payers, true, err
	case user.Set && q.paidByParticipantID != nil:
		return nil, false, app.InvalidField("paidByParticipantId", "Give either paidByUserId or paidByParticipantId, not both")
	case user.Set && user.V == nil:
		return []money.PersonAmount{}, true, nil
	}
	named, field := refOf(user.V, q.paidByParticipantID), "paidByUserId"
	switch {
	case q.paidByParticipantID != nil:
		field = "paidByParticipantId"
	case !user.Set:
		return nil, false, nil
	}
	person, err := requirePerson(r, named, field, personWords{notAMember: "User does not exist"}, keep)
	if err != nil {
		return nil, false, err
	}
	return []money.PersonAmount{{UserID: person.ID, Outside: person.Outside, AmountMinor: max(amount, -amount)}}, true, nil
}

// entryShares are the frozen shares of entries, by entry; where is a condition on cost_entry_shares s and
// cost_entries e.
func entryShares(c *app.Ctx, where string, args ...any) (map[string][]money.Share, error) {
	rows, err := db.Query[row.CostEntryShare](c.DB, "SELECT "+row.CostEntryShareTable.Cols("s")+
		" FROM cost_entry_shares s JOIN cost_entries e ON e.id = s.entry_id "+where, args...)
	out := map[string][]money.Share{}
	for _, r := range rows {
		p := refOf(r.UserID, r.ParticipantID)
		out[r.EntryID] = append(out[r.EntryID], money.Share{UserID: p.ID, Outside: p.Outside, ShareBPS: r.ShareBps, ShareMinor: r.ShareMinor})
	}
	return out, err
}

// entryPayers are the payer rows of entries, by entry; where is a condition on cost_entry_payers p and cost_entries e.
func entryPayers(c *app.Ctx, where string, args ...any) (map[string][]money.PersonAmount, error) {
	rows, err := db.Query[row.CostEntryPayer](c.DB, "SELECT "+row.CostEntryPayerTable.Cols("p")+
		" FROM cost_entry_payers p JOIN cost_entries e ON e.id = p.entry_id "+where, args...)
	out := map[string][]money.PersonAmount{}
	for _, r := range rows {
		p := refOf(r.UserID, r.ParticipantID)
		out[r.EntryID] = append(out[r.EntryID], money.PersonAmount{UserID: p.ID, Outside: p.Outside, AmountMinor: r.AmountMinor})
	}
	return out, err
}

// writeShares replaces the frozen shares of an entry.
func writeShares(c *app.Ctx, entryID string, shares []money.Share) error {
	if _, err := db.Delete[row.CostEntryShare](c.DB, "WHERE entry_id = ?", entryID); err != nil {
		return err
	}
	for _, s := range shares {
		userID, participantID := personRef{s.UserID, s.Outside}.columns()
		if _, err := db.Insert[row.CostEntryShare](c.DB, db.Set{
			"entry_id": entryID, "user_id": userID, "participant_id": participantID, "share_bps": s.ShareBPS, "share_minor": s.ShareMinor,
		}); err != nil {
			return err
		}
	}
	return nil
}

// writePayers replaces the payer rows of an entry (money.StoredPayers says which payers are rows at all).
func writePayers(c *app.Ctx, entryID string, payers []money.PersonAmount) error {
	if _, err := db.Delete[row.CostEntryPayer](c.DB, "WHERE entry_id = ?", entryID); err != nil {
		return err
	}
	for _, p := range payers {
		userID, participantID := personRef{p.UserID, p.Outside}.columns()
		if _, err := db.Insert[row.CostEntryPayer](c.DB, db.Set{
			"entry_id": entryID, "user_id": userID, "participant_id": participantID, "amount_minor": p.AmountMinor,
		}); err != nil {
			return err
		}
	}
	return nil
}
