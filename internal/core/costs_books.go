package core

import (
	"cmp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	bookOrder           = "archived_at IS NOT NULL, sort_order, created_at, id"
	lastOrdinaryMessage = "This is the last open cost book without people outside the household, where entries without a book go; create another one first"
	lastBookMessage     = "This is the last cost book that is not archived; create another one first"
	groupDefaultMessage = "A cost book with people outside the household cannot be the default: entries without a book would land among them"
	groupOwnership      = "A cost book with people outside the household has no ownership split: use equal, custom or none"
	bookTaken           = "A cost book with this name or slug already exists"
)

var ordinaryBook = "archived_at IS NULL AND " + notInGroupBook("cost_books.id")

// currentDefault is the open ordinary book that carries the default flag, else (a database nobody flagged, which is never
// left behind) the first open ordinary one. A group book is never the default.
func currentDefault(c *app.Ctx) (*row.CostBook, error) {
	return db.Find[row.CostBook](c.DB, "WHERE "+ordinaryBook+" ORDER BY is_default DESC, "+bookOrder)
}

// defaultCostBook is where an entry goes when the request names no book: entries nobody named a book for must not land
// among people outside the household.
func defaultCostBook(c *app.Ctx) (row.CostBook, error) {
	book, err := currentDefault(c)
	if err != nil {
		return row.CostBook{}, err
	}
	if book == nil {
		return row.CostBook{}, app.InvalidField("bookId",
			"There is no cost book that accepts entries without a book named; create or restore one without people outside the household")
	}
	return *book, nil
}

// FindCostBook is nil when there is no such book.
func FindCostBook(c *app.Ctx, id string) (*row.CostBook, error) {
	return db.Get[row.CostBook](c.DB, id)
}

func getCostBookRow(c *app.Ctx, id string) (row.CostBook, error) {
	book, err := FindCostBook(c, id)
	if err != nil || book == nil {
		return row.CostBook{}, orNotFound(err, "Cost book")
	}
	return *book, nil
}

// OpenCostBookID is the id when its book is there and not archived, else nil: what a stored preference may still point at.
func OpenCostBookID(c *app.Ctx, id *string) (*string, error) {
	if filled(id) == nil {
		return nil, nil
	}
	book, err := FindCostBook(c, *id)
	if err != nil || book == nil || book.ArchivedAt != nil {
		return nil, err
	}
	return &book.ID, nil
}

// OpenCostBookIDs is the books that are not archived.
func OpenCostBookIDs(c *app.Ctx) (map[string]bool, error) {
	ids, err := db.Query[string](c.DB, "SELECT id FROM cost_books WHERE archived_at IS NULL")
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out, err
}

// requireCostBook is the book a request names; a missing one is a 400 on the field.
func requireCostBook(c *app.Ctx, id, field string) (row.CostBook, error) {
	book, err := FindCostBook(c, id)
	if err != nil {
		return row.CostBook{}, err
	}
	if book == nil {
		return row.CostBook{}, app.InvalidField(field, "Cost book does not exist")
	}
	return *book, nil
}

// requireOpenCostBook is a book that takes new entries.
func requireOpenCostBook(c *app.Ctx, id, field string) (row.CostBook, error) {
	book, err := requireCostBook(c, id, field)
	if err == nil && book.ArchivedAt != nil {
		err = app.InvalidField(field, "This cost book is archived; restore it to book into it")
	}
	return book, err
}

type costBookRecord struct {
	row.CostBook
	EntryCount, SettlementCount int64
}

// costBooks reads books with their counts.
func costBooks(c *app.Ctx, rest string, args ...any) ([]costBookRecord, error) {
	return db.Query[costBookRecord](c.DB, "SELECT "+row.CostBookTable.Cols("b")+`,
		(SELECT count(*) FROM cost_entries WHERE cost_entries.book_id = b.id),
		(SELECT count(*) FROM settlements WHERE settlements.book_id = b.id)
		FROM cost_books b `+rest, args...)
}

// wireCostBooks lists for each book its people: a group book's own, archived ones last, else every household member.
func wireCostBooks(c *app.Ctx, records []costBookRecord, where string, args ...any) ([]contract.CostBook, error) {
	current, err := currentDefault(c)
	if err != nil {
		return nil, err
	}
	people, err := bookPeople(c, where, args...)
	if err != nil {
		return nil, err
	}
	members, err := householdMembers(c)
	if err != nil {
		return nil, err
	}
	return mapSlice(records, func(b costBookRecord) contract.CostBook {
		out := wire[contract.CostBook](b, "IsDefault", "Group", "Participants")
		out.IsDefault = current != nil && b.ID == current.ID
		own := people[b.ID]
		out.Group = new(len(own) > 0)
		list := members
		if len(own) > 0 {
			// Already in their order; the archived ones go last.
			list = slices.Clone(own)
			slices.SortStableFunc(list, func(a, b rosterPerson) int {
				switch {
				case a.Archived == b.Archived:
					return 0
				case a.Archived:
					return 1
				}
				return -1
			})
		}
		out.Participants = mapSlice(list, func(p rosterPerson) contract.CostBookParticipant {
			userID, participantID := personRef{p.ID, p.Outside}.columns()
			return contract.CostBookParticipant{ID: p.ID, UserID: userID, ParticipantID: participantID, Name: p.Name, Outside: p.Outside, Archived: p.Archived}
		})
		return out
	}), nil
}

func ListCostBooks(c *app.Ctx, q contract.ListCostBooksQuery) (contract.Page[contract.CostBook], error) {
	where := "WHERE archived_at IS NULL"
	if or(q.IncludeArchived, false) {
		where = ""
	}
	records, err := costBooks(c, where+" ORDER BY "+bookOrder)
	if err != nil {
		return contract.Page[contract.CostBook]{}, err
	}
	books, err := wireCostBooks(c, records, "")
	if err != nil {
		return contract.Page[contract.CostBook]{}, err
	}
	return app.Paginate(books, q.Cursor, q.Limit)
}

func GetCostBook(c *app.Ctx, id string) (contract.CostBook, error) {
	records, err := costBooks(c, "WHERE b.id = ?", id)
	if err != nil || len(records) == 0 {
		return contract.CostBook{}, orNotFound(err, "Cost book")
	}
	books, err := wireCostBooks(c, records, "WHERE cost_book_participants.book_id = ?", id)
	if err != nil {
		return contract.CostBook{}, err
	}
	return books[0], nil
}

// costBookNameTaken compares names by js.NameKey (SQLite's own lower() folds ASCII only), so that "auto" cannot join an
// "Auto" a picker would show twice.
func costBookNameTaken(c *app.Ctx, name, except string) (bool, error) {
	books, err := db.List[row.CostBook](c.DB, "")
	return slices.ContainsFunc(books, func(b row.CostBook) bool {
		return b.ID != except && js.NameKey(b.Name) == js.NameKey(name)
	}), err
}

// makeDefault gives the flag to one book and takes it from every other.
func makeDefault(c *app.Ctx, id string) error {
	if _, err := db.Update[row.CostBook](c.DB, db.Set{"is_default": false}, "WHERE is_default = 1"); err != nil {
		return err
	}
	_, err := db.Update[row.CostBook](c.DB, db.Set{"is_default": true}, "WHERE id = ?", id)
	return err
}

// ensureDefault runs after a book was archived or deleted: when the flag is gone, the first open ordinary book gets it.
func ensureDefault(c *app.Ctx) error {
	book, err := currentDefault(c)
	if err != nil || book == nil || book.IsDefault {
		return err
	}
	return makeDefault(c, book.ID)
}

func CreateCostBook(c *app.Ctx, body contract.CreateCostBookRequest) (out contract.CostBook, err error) {
	err = c.Tx(func() error {
		if taken, err := costBookNameTaken(c, body.Name, ""); err != nil || taken {
			return cmp.Or(err, error(app.Conflict("A cost book with this name already exists")))
		}
		slug, err := slugIn[row.CostBook](c, body.Slug, body.Name, "A cost book with this slug already exists")
		if err != nil {
			return err
		}
		group := len(body.Participants) > 0
		switch {
		case len(body.Participants) == 1:
			return peopleProblem("A cost book with its own people needs at least two")
		case group && or(body.DefaultSplitMode, "") == contract.CostSplitModeOwnership:
			return app.InvalidField("defaultSplitMode", groupOwnership)
		case group && or(body.IsDefault, false):
			return app.InvalidField("isDefault", groupDefaultMessage)
		case slices.ContainsFunc(body.Participants, func(p contract.CostBookParticipantInput) bool { return p.ParticipantID != nil }):
			return peopleProblem("A new cost book has nobody to point at: name a member by userId and a person outside the household by name")
		}
		last, err := db.Value[*int64](c.DB, "SELECT max(sort_order) FROM cost_books")
		if err != nil {
			return err
		}
		split := contract.CostSplitModeOwnership
		if group {
			split = contract.CostSplitModeEqual
		}
		book, err := db.Insert[row.CostBook](c.DB, db.Set{
			"name": body.Name, "slug": slug, "icon": body.Icon.V,
			"default_split_mode": or(body.DefaultSplitMode, split),
			"tax_relevant":       or(body.TaxRelevant, false),
			"sort_order":         or(body.SortOrder, or(last, -1)+1),
		})
		if err != nil {
			return err
		}
		if or(body.IsDefault, false) {
			if err := makeDefault(c, book.ID); err != nil {
				return err
			}
		}
		if group {
			if err := applyParticipants(c, book.ID, body.Participants); err != nil {
				return err
			}
		}
		out, err = GetCostBook(c, book.ID)
		return err
	})
	if db.IsUnique(err) {
		err = app.Conflict(bookTaken)
	}
	return out, err
}

// UpdateCostBook changes a book. Archiving closes it to new entries; what is booked stays and counts in the balances.
func UpdateCostBook(c *app.Ctx, id string, patch contract.UpdateCostBookRequest) (out contract.CostBook, err error) {
	err = c.Tx(func() error {
		current, err := GetCostBook(c, id)
		if err != nil {
			return err
		}
		if patch.Name != nil {
			if taken, err := costBookNameTaken(c, *patch.Name, id); err != nil || taken {
				return cmp.Or(err, error(app.Conflict("A cost book with this name already exists")))
			}
		}
		if patch.Slug != nil && *patch.Slug != "" && *patch.Slug != current.Slug {
			if n, err := db.Count[row.CostBook](c.DB, "WHERE slug = ?", *patch.Slug); err != nil || n > 0 {
				return cmp.Or(err, error(app.Conflict("A cost book with this slug already exists")))
			}
		}
		group := or(current.Group, false)
		if or(patch.Archived, false) && current.ArchivedAt == nil {
			if err := assertAnotherBook(c, group); err != nil {
				return err
			}
		}
		staysArchived := or(patch.Archived, current.ArchivedAt != nil)
		isDefault := patch.IsDefault != nil && *patch.IsDefault
		switch {
		case group && or(patch.DefaultSplitMode, "") == contract.CostSplitModeOwnership:
			return app.InvalidField("defaultSplitMode", groupOwnership)
		case isDefault && group:
			return app.InvalidField("isDefault", groupDefaultMessage)
		case isDefault && staysArchived:
			return app.InvalidField("isDefault", "An archived cost book cannot be the default; restore it first")
		case patch.IsDefault != nil && !isDefault && current.IsDefault && !staysArchived:
			return app.Conflict("This is the default cost book; make another one the default instead")
		}
		set := db.From(patch, "archived", "isDefault")
		if patch.Archived != nil {
			set["archived_at"] = archivedAt(c, *patch.Archived, current.ArchivedAt)
		}
		if len(set) > 0 {
			if _, err := db.Update[row.CostBook](c.DB, set, "WHERE id = ?", id); err != nil {
				return err
			}
		}
		if isDefault {
			if err := makeDefault(c, id); err != nil {
				return err
			}
		}
		if err := ensureDefault(c); err != nil {
			return err
		}
		out, err = GetCostBook(c, id)
		return err
	})
	if db.IsUnique(err) {
		err = app.Conflict(bookTaken)
	}
	return out, err
}

// assertAnotherBook refuses to take away the last open book, or the last open one without people of its own.
func assertAnotherBook(c *app.Ctx, group bool) error {
	if n, err := db.Count[row.CostBook](c.DB, "WHERE archived_at IS NULL"); err != nil || n <= 1 {
		return cmp.Or(err, error(app.Conflict(lastBookMessage)))
	}
	if group {
		return nil
	}
	if n, err := db.Count[row.CostBook](c.DB, "WHERE "+ordinaryBook); err != nil || n <= 1 {
		return cmp.Or(err, error(app.Conflict(lastOrdinaryMessage).With(map[string]any{"lastOrdinaryBook": true})))
	}
	return nil
}

// DeleteCostBook deletes an empty book; its budgets go with it.
func DeleteCostBook(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		current, err := GetCostBook(c, id)
		if err != nil {
			return err
		}
		if current.EntryCount > 0 || current.SettlementCount > 0 {
			return app.Conflict("This cost book still has entries or payments; archive it instead").
				With(map[string]any{"entryCount": current.EntryCount, "settlementCount": current.SettlementCount})
		}
		recurrences, err := db.Count[row.CostRecurrence](c.DB, "WHERE book_id = ?", id)
		if err != nil {
			return err
		}
		if recurrences > 0 {
			return app.Conflict("This cost book still has recurring costs; delete them or move them to another book first").
				With(map[string]any{"recurrenceCount": recurrences})
		}
		if current.ArchivedAt == nil {
			if err := assertAnotherBook(c, or(current.Group, false)); err != nil {
				return err
			}
		}
		if err := deleteByID[row.CostBook](c, id, "Cost book"); err != nil {
			return err
		}
		return ensureDefault(c)
	})
}

// SetCostBookParticipants makes a book a group book with these people, or with an empty list an ordinary one again.
func SetCostBookParticipants(c *app.Ctx, id string, body contract.SetCostBookParticipantsRequest) (out contract.CostBook, err error) {
	err = c.Tx(func() error {
		current, err := GetCostBook(c, id)
		if err != nil {
			return err
		}
		// The default book is where an entry without a book goes: people outside the household must not get such entries.
		if current.IsDefault && !or(current.Group, false) && len(body.Participants) > 0 {
			return app.Conflict("This is the default cost book, where entries without a book go: make another book the default before giving this one people of its own").
				With(map[string]any{"isDefault": true})
		}
		if err := applyParticipants(c, id, body.Participants); err != nil {
			return err
		}
		out, err = GetCostBook(c, id)
		return err
	})
	return out, err
}
