package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

const costDashboardPayments = 3

// partiesOf is the people a view lists: everybody of the book. A person who is archived in a group book is listed only
// while the ledger has anything of theirs.
func partiesOf(r roster, involved func(id string) bool) []money.Named {
	out := []money.Named{}
	for _, p := range r.people {
		if !p.Archived || involved(p.ID) {
			out = append(out, money.Named{ID: p.ID, Name: p.Name, Outside: p.Outside})
		}
	}
	return out
}

func balanceNames(rows []money.Balance) map[string]*string {
	out := make(map[string]*string, len(rows))
	for _, r := range rows {
		out[r.UserID] = r.UserName
	}
	return out
}

// sides names a person of the ledger as the API does: a member by userId, an outside person by participantId.
func sides(id string, outside bool) (userID, participantID *string) {
	if outside {
		return nil, &id
	}
	return &id, nil
}

// partyRows is the balances as `parties`.
func partyRows(rows []money.Balance) []contract.PartyBalance {
	return mapSlice(rows, func(r money.Balance) contract.PartyBalance {
		out := contract.PartyBalance{Name: r.UserName, Outside: r.Outside, PaidMinor: r.PaidMinor, ShareMinor: r.ShareMinor,
			SentMinor: r.SentMinor, ReceivedMinor: r.ReceivedMinor, BalanceMinor: r.BalanceMinor}
		out.UserID, out.ParticipantID = sides(r.UserID, r.Outside)
		return out
	})
}

// transferRows is the payments that square the balances, between any two people.
func transferRows(transfers []money.Transfer, rows []money.Balance) []contract.SuggestedTransfer {
	people := byID(rows, func(r money.Balance) string { return r.UserID })
	return mapSlice(transfers, func(t money.Transfer) contract.SuggestedTransfer {
		from, to := people[t.FromUserID], people[t.ToUserID]
		out := contract.SuggestedTransfer{FromName: from.UserName, FromOutside: from.Outside, ToName: to.UserName,
			ToOutside: to.Outside, AmountMinor: t.AmountMinor}
		out.FromUserID, out.FromParticipantID = sides(t.FromUserID, from.Outside)
		out.ToUserID, out.ToParticipantID = sides(t.ToUserID, to.Outside)
		return out
	})
}

// crossBookSettlements is the payments across all books, which the view of one book leaves out.
func crossBookSettlements(c *app.Ctx, currency string) (*contract.CostBalancesCrossBookSettlements, error) {
	return db.QueryOne[contract.CostBalancesCrossBookSettlements](c.DB, "SELECT count(*), coalesce(sum("+amountIn("s")+
		"), 0) FROM settlements s WHERE s.book_id IS NULL AND "+countsIn("s"), currency, currency, currency)
}

// CostBalances is where everybody stands, all time: paid minus share over the split entries with a payer, plus the
// payments handed over minus those received; positive means the others owe this person. Each suggested payment says
// whether the caller may record it.
func CostBalances(c *app.Ctx, bookID *string) (contract.CostBalances, error) {
	return costBalances(c, bookID, c.User)
}

// costBalances: with a book the numbers are that book's alone, payments across all books excluded (they cannot be
// attributed to one book). Without, every ordinary book counts, archived ones too, and so do payments across all books;
// group books have balances of their own. A group book has no `suggestedPayments`, since those cannot tell payments with
// outside people apart.
func costBalances(c *app.Ctx, bookID *string, viewer *app.User) (out contract.CostBalances, err error) {
	household, err := GetHousehold(c)
	if err != nil {
		return out, err
	}
	currency := household.Currency
	out = contract.CostBalances{Currency: currency, People: []contract.CostBalancesPeople{},
		SuggestedPayments: []contract.DashboardBalancesSuggestedPayment{}}
	bookID = filled(bookID)
	if bookID != nil {
		book, err := getCostBookRow(c, *bookID)
		if err != nil {
			return out, err
		}
		out.Book = &contract.CostBalancesBook{ID: book.ID, Name: book.Name}
	}
	people, err := loadRoster(c, bookID)
	if err != nil {
		return out, err
	}
	out.Group = &people.group

	var entryScope, paymentScope db.Filter
	if bookID != nil {
		entryScope.Add("e.book_id = ?", *bookID)
		paymentScope.Add("book_id = ?", *bookID)
	} else {
		entryScope.Add(notInGroupBook("e.book_id"))
		paymentScope.Add(notInGroupBook("settlements.book_id"))
	}
	where := entryScope.Where()
	entries, err := db.Query[row.CostEntry](c.DB, "SELECT "+row.CostEntryTable.Cols("e")+" FROM cost_entries e "+where, entryScope.Args...)
	if err != nil {
		return out, err
	}
	shares, err := entryShares(c, where, entryScope.Args...)
	if err != nil {
		return out, err
	}
	payers, err := entryPayers(c, where, entryScope.Args...)
	if err != nil {
		return out, err
	}
	payments, err := db.List[row.Settlement](c.DB, paymentScope.Where(), paymentScope.Args...)
	if err != nil {
		return out, err
	}

	ledger := money.NewLedger()
	for _, e := range entries {
		if entry, ok := ledgerEntryOf(e, currency); ok {
			ledger.Book(entry, shares[e.ID], payers[e.ID])
		} else {
			out.OtherCurrencyCount++
		}
	}
	for _, p := range payments {
		if amount := money.HouseholdAmount(p.AmountMinor, p.Currency, p.BaseAmountMinor, p.BaseCurrency, currency); amount != nil {
			ledger.BookPayment(refOf(p.FromUserID, p.FromParticipantID).ID, refOf(p.ToUserID, p.ToParticipantID).ID, *amount)
		} else {
			out.OtherCurrencyCount++
		}
	}
	rows := ledger.Balances(partiesOf(people, ledger.Involves))
	transfers := money.Settle(rows)
	out.UnassignedPayerCount = ledger.Unassigned
	if bookID != nil {
		if out.CrossBookSettlements, err = crossBookSettlements(c, currency); err != nil {
			return out, err
		}
	}
	for _, r := range rows {
		if !r.Outside {
			out.People = append(out.People, contract.CostBalancesPeople{UserID: r.UserID, UserName: r.UserName, PaidMinor: r.PaidMinor,
				ShareMinor: r.ShareMinor, SentMinor: r.SentMinor, ReceivedMinor: r.ReceivedMinor, BalanceMinor: r.BalanceMinor})
		}
	}
	if !people.group {
		names := balanceNames(rows)
		for _, t := range transfers {
			out.SuggestedPayments = append(out.SuggestedPayments, contract.DashboardBalancesSuggestedPayment{FromUserID: t.FromUserID,
				FromName: names[t.FromUserID], ToUserID: t.ToUserID, ToName: names[t.ToUserID], AmountMinor: t.AmountMinor})
		}
	}
	out.Parties, out.SuggestedTransfers = partyRows(rows), transferRows(transfers, rows)
	if viewer != nil {
		for i, p := range out.SuggestedPayments {
			out.SuggestedPayments[i].CanRecord = new(money.MayRecordPayment(viewer.ID, viewer.Role, p.ToUserID, false))
		}
		for i, t := range out.SuggestedTransfers {
			receiver := refOf(t.ToUserID, t.ToParticipantID).ID
			out.SuggestedTransfers[i].CanRecord = new(money.MayRecordPayment(viewer.ID, viewer.Role, receiver, t.ToOutside))
		}
	}
	return out, nil
}

// DashboardBalances is the caller's place in the running balance across all books: CostBalances cut down, so that it
// cannot disagree with the balance page.
func DashboardBalances(c *app.Ctx) (out contract.DashboardBalances, err error) {
	all, err := costBalances(c, nil, c.User)
	if err != nil {
		return out, err
	}
	out = contract.DashboardBalances{Currency: all.Currency, SuggestedPaymentCount: int64(len(all.SuggestedPayments)),
		SuggestedPayments: all.SuggestedPayments[:min(costDashboardPayments, len(all.SuggestedPayments))]}
	for _, p := range all.People {
		if c.User != nil && p.UserID == c.User.ID {
			out.MyBalanceMinor = p.BalanceMinor
		}
		out.HasActivity = out.HasActivity || p.PaidMinor != 0 || p.ShareMinor != 0 || p.SentMinor != 0 || p.ReceivedMinor != 0
	}
	return out, nil
}
