package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type settlementRecord struct {
	row.Settlement
	BookName, FromName, ToName *string
	Rowid                      int64
}

// from and to are who handed the money over and who received it: a member or a person outside the household.
func (s settlementRecord) from() personRef { return refOf(s.FromUserID, s.FromParticipantID) }

func (s settlementRecord) to() personRef { return refOf(s.ToUserID, s.ToParticipantID) }

func querySettlements(c *app.Ctx, rest string, args ...any) ([]settlementRecord, error) {
	return db.Query[settlementRecord](c.DB, "SELECT "+row.SettlementTable.Cols("s")+`, b.name,
		coalesce(fu.display_name, fu.username, fo.name), coalesce(tu.display_name, tu.username, tpo.name), s.rowid
		FROM settlements s LEFT JOIN cost_books b ON b.id = s.book_id
		LEFT JOIN users fu ON fu.id = s.from_user_id LEFT JOIN users tu ON tu.id = s.to_user_id
		LEFT JOIN cost_book_participants fo ON fo.id = s.from_participant_id
		LEFT JOIN cost_book_participants tpo ON tpo.id = s.to_participant_id `+rest, args...)
}

func getSettlement(c *app.Ctx, id string) (settlementRecord, error) {
	found, err := querySettlements(c, "WHERE s.id = ?", id)
	if err != nil || len(found) == 0 {
		return settlementRecord{}, orNotFound(err, "Settlement")
	}
	return found[0], nil
}

// mayRecord: the receiver of a payment, any member when the receiver is outside the household, an administrator.
func mayRecord(caller *app.User, receiver personRef) bool {
	return caller != nil && money.MayRecordPayment(caller.ID, caller.Role, receiver.ID, receiver.Outside)
}

func requireReceiver(caller *app.User, receiver personRef) error {
	if mayRecord(caller, receiver) {
		return nil
	}
	return app.Forbidden("Only the person who receives a payment, or an administrator, may record, change or delete it").
		With(map[string]any{"code": "settlement_receiver_only"})
}

func wireSettlement(s settlementRecord, caller *app.User) contract.Settlement {
	from, to := s.from(), s.to()
	out := wire[contract.Settlement](s, "FromUserID", "FromParticipantID", "FromOutside", "ToUserID", "ToParticipantID",
		"ToOutside", "ExchangeRate", "ConvertedAmountMinor", "ConvertedCurrency", "CanEdit")
	out.FromUserID, out.ToUserID = from.ID, to.ID
	out.FromParticipantID, out.ToParticipantID = schema.Maybe(s.FromParticipantID), schema.Maybe(s.ToParticipantID)
	out.FromOutside, out.ToOutside = &from.Outside, &to.Outside
	out.ExchangeRate, out.ConvertedAmountMinor = schema.Maybe(s.ExchangeRate), schema.Maybe(s.BaseAmountMinor)
	out.ConvertedCurrency = schema.Maybe(s.BaseCurrency)
	out.CanEdit = new(mayRecord(caller, to))
	return out
}

func GetSettlement(c *app.Ctx, id string) (contract.Settlement, error) {
	s, err := getSettlement(c, id)
	if err != nil {
		return contract.Settlement{}, err
	}
	return wireSettlement(s, c.User), nil
}

// ListSettlements is newest first by date, then by when it was entered. Without a book the list is the one that explains
// the household's balance: the payments of group books are left out, between members too, unless includeOutside asks for
// everything; with a group book its payments between members are listed and those with outside people are opt-in.
func ListSettlements(c *app.Ctx, q contract.ListSettlementsQuery) (page contract.Page[contract.Settlement], err error) {
	var f db.Filter
	bookID := filled(q.BookID)
	if bookID != nil {
		if _, err := getCostBookRow(c, *bookID); err != nil {
			return page, err
		}
		f.Add("s.book_id = ?", *bookID)
	}
	if q.Year != nil {
		from, to := costYear(*q.Year)
		f.Add("s.date >= ? AND s.date <= ?", from, to)
	}
	if from := filled(q.From); from != nil {
		f.Add("s.date >= ?", *from)
	}
	if to := filled(q.To); to != nil {
		f.Add("s.date <= ?", *to)
	}
	outsideAsked := false
	if who := or(filled(q.UserID), ""); who != "" {
		if who == "me" && c.User != nil {
			who = c.User.ID
		}
		// Asking for the payments of a person outside the household is asking for payments with outside people.
		n, err := db.Count[row.CostBookParticipant](c.DB, "WHERE id = ? AND name IS NOT NULL", who)
		if err != nil {
			return page, err
		}
		outsideAsked = n > 0
		f.Add("s.from_user_id = ? OR s.to_user_id = ? OR s.from_participant_id = ? OR s.to_participant_id = ?", who, who, who, who)
	}
	// An app from before group books would otherwise meet an id it does not know, and payments it cannot add to any
	// balance it shows.
	if !or(q.IncludeOutside, outsideAsked) {
		f.Add("s.from_participant_id IS NULL AND s.to_participant_id IS NULL")
		if bookID == nil {
			f.Add(notInGroupBook("s.book_id"))
		}
	}
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[costCursor](*q.Cursor)
		if err != nil {
			return page, err
		}
		f.Add("(s.date, s.created_at, s.rowid) < (?, ?, ?)", at.D, at.T, at.R)
	}
	found, err := querySettlements(c, f.Where()+" ORDER BY s.date DESC, s.created_at DESC, s.rowid DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return page, err
	}
	found, next := app.PageOf(found, q.Limit, func(s settlementRecord) any { return costCursor{s.Date, int64(s.CreatedAt), s.Rowid} })
	return contract.Page[contract.Settlement]{
		Items:      mapSlice(found, func(s settlementRecord) contract.Settlement { return wireSettlement(s, c.User) }),
		NextCursor: next,
	}, nil
}

// checkParties checks the two people of a payment against its book: members must exist (and take part, in a group book),
// outside people must belong to the group book, and the two must differ. People archived in the book may still be paid:
// closing a trip is settled afterwards.
func checkParties(c *app.Ctx, bookID *string, from, to personRef) error {
	if (from.Outside || to.Outside) && bookID == nil {
		return app.InvalidField("bookId", "A payment with a person outside the household needs the cost book of the group")
	}
	r, err := loadRoster(c, bookID)
	if err != nil {
		return err
	}
	field := func(side string, p personRef) string {
		if p.Outside {
			return side + "ParticipantId"
		}
		return side + "UserId"
	}
	keep := map[string]bool{from.ID: true, to.ID: true}
	words := personWords{notAMember: "User does not exist"}
	a, err := requirePerson(r, from, field("from", from), words, keep)
	if err != nil {
		return err
	}
	b, err := requirePerson(r, to, field("to", to), words, keep)
	if err != nil {
		return err
	}
	if a.ID == b.ID {
		return app.InvalidField(field("to", to), "A payment needs two different people")
	}
	return nil
}

// createSettlement records a payment between two people without asking who records it, and answers its id. It is not a
// cost: it counts in no expense total and only moves the balances. It may name a book, archived or not, or none to settle
// across all books.
func createSettlement(c *app.Ctx, in contract.CreateSettlementRequest, createdBy *string) (id string, err error) {
	err = c.Tx(func() error {
		bookID := filled(in.BookID.V)
		if bookID != nil {
			if _, err := requireCostBook(c, *bookID, "bookId"); err != nil {
				return err
			}
		}
		from, to := refOf(in.FromUserID, in.FromParticipantID), refOf(in.ToUserID, in.ToParticipantID)
		if err := checkParties(c, bookID, from, to); err != nil {
			return err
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
		set := db.Set{"book_id": bookID, "amount_minor": in.AmountMinor, "currency": currency, "date": or(in.Date, c.Today),
			"note": in.Note.V, "created_by": createdBy, "idempotency_key": in.IdempotencyKey, "created_at": c.Instant()}
		set["from_user_id"], set["from_participant_id"] = from.columns()
		set["to_user_id"], set["to_participant_id"] = to.columns()
		frozen.put(set)
		created, err := db.Insert[row.Settlement](c.DB, set)
		id = created.ID
		return err
	})
	return id, err
}

// RecordSettlement is POST /settlements. Only the person who receives a payment records it (or anybody when the receiver
// is outside the household, or an administrator), which is checked before the key or the rest of the request. With an
// idempotency key the caller's earlier payment with that key is answered (replayed) and nothing is recorded; the same key
// for a different payment is a 409.
func RecordSettlement(c *app.Ctx, in contract.CreateSettlementRequest) (out contract.Settlement, replayed bool, err error) {
	if err := requireReceiver(c.User, refOf(in.ToUserID, in.ToParticipantID)); err != nil {
		return out, false, err
	}
	key := filled(in.IdempotencyKey)
	replay := func() (bool, error) {
		if key == nil {
			return false, nil
		}
		found, err := querySettlements(c, "WHERE s.created_by = ? AND s.idempotency_key = ?", c.User.ID, *key)
		if err != nil || len(found) == 0 {
			return false, err
		}
		household, err := GetHousehold(c)
		if err != nil {
			return false, err
		}
		e := found[0]
		if e.from().ID != refOf(in.FromUserID, in.FromParticipantID).ID || e.to().ID != refOf(in.ToUserID, in.ToParticipantID).ID ||
			e.AmountMinor != in.AmountMinor || e.Currency != or(in.Currency, household.Currency) || !same(e.BookID, in.BookID.V) ||
			(in.ExchangeRate != nil && !same(e.ExchangeRate, in.ExchangeRate)) ||
			(in.ConvertedAmountMinor != nil && !same(e.BaseAmountMinor, in.ConvertedAmountMinor)) {
			return false, costConflict(contract.CostConflictCodeIdempotencyKeyReused, "This idempotency key was used for another payment", nil)
		}
		out = wireSettlement(e, c.User)
		return true, nil
	}
	if found, err := replay(); found || err != nil {
		return out, found, err
	}
	id, err := createSettlement(c, in, &c.User.ID)
	if db.IsUnique(err) && key != nil {
		if found, replayErr := replay(); found || replayErr != nil {
			return out, found, replayErr
		}
	}
	if err != nil {
		return out, false, err
	}
	out, err = GetSettlement(c, id)
	return out, false, err
}

// UpdateSettlement: the caller must be allowed to change the payment as it is and as it would be afterwards, so that a
// payment cannot be handed to somebody else's name or taken over.
func UpdateSettlement(c *app.Ctx, id string, patch contract.UpdateSettlementRequest) (out contract.Settlement, err error) {
	err = c.Tx(func() error {
		current, err := getSettlement(c, id)
		if err != nil {
			return err
		}
		if err := requireReceiver(c.User, current.to()); err != nil {
			return err
		}
		if book := filled(patch.BookID.V); book != nil {
			if _, err := requireCostBook(c, *book, "bookId"); err != nil {
				return err
			}
		}
		named := func(userID, participantID *string, now personRef) personRef {
			if userID == nil && participantID == nil {
				return now
			}
			return refOf(userID, participantID)
		}
		from := named(patch.FromUserID, patch.FromParticipantID, current.from())
		to := named(patch.ToUserID, patch.ToParticipantID, current.to())
		if err := checkParties(c, patch.BookID.Or(current.BookID), from, to); err != nil {
			return err
		}
		if err := requireReceiver(c.User, to); err != nil {
			return err
		}
		household, err := GetHousehold(c)
		if err != nil {
			return err
		}
		amount, currency := or(patch.AmountMinor, current.AmountMinor), or(patch.Currency, current.Currency)
		frozen, converts, err := resolveConversion(conversionRequest{patch.ExchangeRate, patch.ConvertedAmountMinor}, amount, currency, household.Currency)
		if err == nil && !converts {
			frozen, converts, err = carryConversion(conversionOf(current.ExchangeRate, current.BaseAmountMinor, current.BaseCurrency),
				current.AmountMinor, current.Currency, amount, currency, household.Currency, "payment")
		}
		if err != nil {
			return err
		}
		set := db.From(patch, "fromUserId", "fromParticipantId", "toUserId", "toParticipantId", "exchangeRate", "convertedAmountMinor")
		set["from_user_id"], set["from_participant_id"] = from.columns()
		set["to_user_id"], set["to_participant_id"] = to.columns()
		if converts {
			frozen.put(set)
		}
		if _, err := db.Update[row.Settlement](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		out, err = GetSettlement(c, id)
		return err
	})
	return out, err
}

func DeleteSettlement(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		current, err := getSettlement(c, id)
		if err != nil {
			return err
		}
		if err := requireReceiver(c.User, current.to()); err != nil {
			return err
		}
		return deleteByID[row.Settlement](c, id, "Settlement")
	})
}
