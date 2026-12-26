package core

import (
	"cmp"
	"slices"
	"strings"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

// costNameKey is what two names of tags, books or people are compared by: composed and lower case, so "Übernachtung",
// "übernachtung" and a name typed with a combining diaeresis are one. SQLite's lower() only folds ASCII.
func costNameKey(name string) string { return strings.ToLower(norm.NFC.String(js.Trim(name))) }

// personRef names a person money is booked for: a household member, or a person outside the household of a group book.
type personRef struct {
	ID      string
	Outside bool
}

// refOf reads a request or a row that names a member by user id, a person outside the household by participant id.
func refOf(userID, participantID *string) personRef {
	if participantID != nil {
		return personRef{*participantID, true}
	}
	return personRef{or(userID, ""), false}
}

// columns are user_id and participant_id of a row, one of them set.
func (p personRef) columns() (userID, participantID *string) {
	if p.Outside {
		return nil, &p.ID
	}
	return &p.ID, nil
}

// rosterPerson is a person of a cost book. OwnershipBPS is 0 for a person outside the household.
type rosterPerson struct {
	money.Person
	Name      *string
	Archived  bool
	SortOrder int64
	// RowID is the stored row of a group book's person, "" in an ordinary book.
	RowID string
}

// roster is who a cost book has: every household member, or for a group book (with rows in cost_book_participants) the
// people of its rows. Everything that names people for an entry or a payment is checked against it.
type roster struct {
	group bool
	// people in the order of the book, archived ones included.
	people []rosterPerson
}

func (r roster) get(id string) (rosterPerson, bool) {
	i := slices.IndexFunc(r.people, func(p rosterPerson) bool { return p.ID == id })
	if i < 0 {
		return rosterPerson{}, false
	}
	return r.people[i], true
}

// active is who may be named on a new entry, by person id.
func (r roster) active() []money.Person {
	out := []money.Person{}
	for _, p := range r.people {
		if !p.Archived {
			out = append(out, p.Person)
		}
	}
	slices.SortFunc(out, func(a, b money.Person) int { return strings.Compare(a.ID, b.ID) })
	return out
}

const userName = "coalesce(users.display_name, users.username)"

// householdMembers is the roster of an ordinary book.
func householdMembers(c *app.Ctx) ([]rosterPerson, error) {
	users, err := db.Query[struct {
		ID           string
		Name         *string
		OwnershipBPS int64
	}](c.DB, "SELECT id, "+userName+", ownership_bps FROM users ORDER BY id")
	out := make([]rosterPerson, len(users))
	for i, u := range users {
		out[i] = rosterPerson{Person: money.Person{ID: u.ID, OwnershipBPS: u.OwnershipBPS}, Name: u.Name, SortOrder: int64(i)}
	}
	return out, err
}

// bookPeople is the people of the group books a condition on cost_book_participants selects, by book, in their order.
func bookPeople(c *app.Ctx, where string, args ...any) (map[string][]rosterPerson, error) {
	rows, err := db.Query[struct {
		row.CostBookParticipant
		UserName     *string
		OwnershipBPS *int64
	}](c.DB, "SELECT "+row.CostBookParticipantTable.Cols("cost_book_participants")+", "+userName+`, users.ownership_bps
		FROM cost_book_participants LEFT JOIN users ON users.id = cost_book_participants.user_id `+where+`
		ORDER BY cost_book_participants.book_id, cost_book_participants.sort_order, cost_book_participants.created_at, cost_book_participants.id`, args...)
	out := map[string][]rosterPerson{}
	for _, r := range rows {
		p := rosterPerson{Archived: r.ArchivedAt != nil, SortOrder: r.SortOrder, RowID: r.ID}
		if r.UserID == nil {
			p.Person, p.Name = money.Person{ID: r.ID, Outside: true}, r.Name
		} else {
			p.Person, p.Name = money.Person{ID: *r.UserID, OwnershipBPS: or(r.OwnershipBPS, 0)}, r.UserName
		}
		out[r.BookID] = append(out[r.BookID], p)
	}
	return out, err
}

// loadRoster is who a book has; nil (nothing named yet) is an ordinary book.
func loadRoster(c *app.Ctx, bookID *string) (roster, error) {
	if bookID != nil {
		people, err := bookPeople(c, "WHERE cost_book_participants.book_id = ?", *bookID)
		if err != nil || len(people[*bookID]) > 0 {
			return roster{true, people[*bookID]}, err
		}
	}
	people, err := householdMembers(c)
	return roster{false, people}, err
}

// groupBookIDs is the books that have people of their own.
func groupBookIDs(c *app.Ctx) (map[string]bool, error) {
	ids, err := db.Query[string](c.DB, "SELECT DISTINCT book_id FROM cost_book_participants")
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out, err
}

// inGroupBook says in SQL whether the book named by the column is a group book; notInGroupBook is the opposite, which
// is also true for a payment without a book.
func inGroupBook(column string) string {
	return "EXISTS (SELECT 1 FROM cost_book_participants WHERE cost_book_participants.book_id = " + column + ")"
}

func notInGroupBook(column string) string { return "NOT " + inGroupBook(column) }

// personWords is what requirePerson says where the general words do not fit.
type personWords struct{ notAMember, unknownOutside string }

// requirePerson is the person a request names, checked against the roster of the book: a member must exist (and take
// part, in a group book), a person outside the household must belong to this group book, and nobody archived is named
// anew, unless keep holds them (the people an entry has already). Every refusal is a 400 on the field.
func requirePerson(r roster, named personRef, field string, words personWords, keep map[string]bool) (rosterPerson, error) {
	person, found := r.get(named.ID)
	refuse := func(message string) (rosterPerson, error) { return rosterPerson{}, app.InvalidField(field, message) }
	switch {
	case named.Outside && !r.group:
		return refuse("This cost book has no people outside the household")
	case named.Outside && !(found && person.Outside):
		return refuse(cmp.Or(words.unknownOutside, "A person outside the household is not in this cost book"))
	case !named.Outside && r.group && len(r.people) > 0 && !found:
		return refuse("A household member who does not take part in this cost book")
	case !named.Outside && (!found || person.Outside):
		return refuse(cmp.Or(words.notAMember, "A person is not a member of the household"))
	case person.Archived && !keep[person.ID]:
		return refuse("A person is archived in this cost book and takes no new entries")
	}
	return person, nil
}

// involvement is how much of a book a person is part of.
type involvement struct {
	id                   string
	entries, settlements int
}

// involvementOf is who is part of anything booked in the book: such a person cannot leave its list.
func involvementOf(c *app.Ctx, bookID string) ([]*involvement, error) {
	named, err := db.Query[struct {
		EntryID               string
		UserID, ParticipantID *string
	}](c.DB, `SELECT s.entry_id, s.user_id, s.participant_id FROM cost_entry_shares s JOIN cost_entries e ON e.id = s.entry_id WHERE e.book_id = ?1
		UNION ALL SELECT p.entry_id, p.user_id, p.participant_id FROM cost_entry_payers p JOIN cost_entries e ON e.id = p.entry_id WHERE e.book_id = ?1
		UNION ALL SELECT id, paid_by_user_id, NULL FROM cost_entries WHERE book_id = ?1`, bookID)
	if err != nil {
		return nil, err
	}
	out := []*involvement{}
	byID := map[string]*involvement{}
	of := func(id string) *involvement {
		if byID[id] == nil {
			byID[id] = &involvement{id: id}
			out = append(out, byID[id])
		}
		return byID[id]
	}
	seen := map[[2]string]bool{}
	for _, n := range named {
		for _, id := range []*string{n.UserID, n.ParticipantID} {
			if id != nil && !seen[[2]string{n.EntryID, *id}] {
				seen[[2]string{n.EntryID, *id}] = true
				of(*id).entries++
			}
		}
	}
	payments, err := db.Query[struct{ From, To string }](c.DB, `SELECT coalesce(from_participant_id, from_user_id),
		coalesce(to_participant_id, to_user_id) FROM settlements WHERE book_id = ?`, bookID)
	for _, p := range payments {
		of(p.From).settlements++
		of(p.To).settlements++
	}
	return out, err
}

func peopleProblem(message string) error { return app.InvalidField("participants", message) }

// orphan is somebody who is part of a book but not among the people it is to have.
type orphan struct {
	UserID          *string `json:"userId"`
	ParticipantID   *string `json:"participantId"`
	Name            *string `json:"name"`
	EntryCount      int     `json:"entryCount"`
	SettlementCount int     `json:"settlementCount"`
}

// refuseOrphans is a 409 for people who are part of the book but not listed, saying who and how much of the book they are.
func refuseOrphans(c *app.Ctx, involved []*involvement, listed map[string]bool, existing map[string]rosterPerson, outsideOnly bool) error {
	orphans := []orphan{}
	for _, i := range involved {
		person, known := existing[i.id]
		outside := known && person.Outside
		if listed[i.id] || outsideOnly && !outside {
			continue
		}
		name := person.Name
		if !known {
			var err error
			if name, err = db.Value[*string](c.DB, "SELECT "+userName+" FROM users WHERE id = ?", i.id); err != nil {
				return err
			}
		}
		userID, participantID := personRef{i.id, outside}.columns()
		orphans = append(orphans, orphan{userID, participantID, name, i.entries, i.settlements})
	}
	if len(orphans) == 0 {
		return nil
	}
	message := "These people are part of entries or payments of this cost book: list them (archived, if they take no new entries) instead of leaving them out"
	if outsideOnly {
		message = "This cost book still has entries or payments with people outside the household; they cannot leave it"
	}
	return app.Conflict(message).With(map[string]any{"people": orphans})
}

// applyParticipants makes the book have exactly these people, in this order; an empty list makes it an ordinary book.
// It runs inside the transaction of the caller.
func applyParticipants(c *app.Ctx, bookID string, input []contract.CostBookParticipantInput) error {
	rows, err := bookPeople(c, "WHERE cost_book_participants.book_id = ?", bookID)
	if err != nil {
		return err
	}
	existing := byID(rows[bookID], func(p rosterPerson) string { return p.ID })
	involved, err := involvementOf(c, bookID)
	if err != nil {
		return err
	}
	if len(input) == 0 {
		if err := refuseOrphans(c, involved, nil, existing, true); err != nil {
			return err
		}
		_, err := db.Delete[row.CostBookParticipant](c.DB, "WHERE book_id = ?", bookID)
		return err
	}
	if len(input) < 2 {
		return peopleProblem("A cost book with its own people needs at least two")
	}

	listed := map[string]bool{}
	members := []string{}
	claimed := map[string]bool{}
	outsideNames := []string{}
	// The names of the people already there are claimed before the new ones, so a clash names the new one.
	newNames := []string{}
	for _, item := range input {
		switch {
		case item.UserID != nil:
			if listed[*item.UserID] {
				return peopleProblem("A member is listed twice")
			}
			listed[*item.UserID] = true
			members = append(members, *item.UserID)
		case item.ParticipantID != nil:
			current, ok := existing[*item.ParticipantID]
			if !ok || !current.Outside {
				return peopleProblem("A person outside the household is not in this cost book")
			}
			if listed[*item.ParticipantID] {
				return peopleProblem("A person is listed twice")
			}
			listed[*item.ParticipantID] = true
			outsideNames = append(outsideNames, or(item.Name, or(current.Name, "")))
		default:
			newNames = append(newNames, or(item.Name, ""))
		}
	}
	if len(members) > 0 {
		known, err := db.Count[row.User](c.DB, "WHERE id IN (?)", db.In(members))
		if err != nil {
			return err
		}
		if int(known) != len(members) {
			return peopleProblem("A person is not a member of the household")
		}
	}
	if err := refuseOrphans(c, involved, listed, existing, false); err != nil {
		return err
	}
	for _, name := range append(outsideNames, newNames...) {
		key := costNameKey(name)
		if claimed[key] {
			return peopleProblem(`The name "` + name + `" is used twice in this book`)
		}
		claimed[key] = true
	}

	err = writeParticipants(c, bookID, input, existing, listed)
	if db.IsUnique(err) {
		return peopleProblem("A name or a member is used twice in this book")
	}
	if err != nil {
		return err
	}
	_, err = db.Update[row.CostBook](c.DB, db.Set{"default_split_mode": contract.CostSplitModeEqual},
		"WHERE id = ? AND default_split_mode = ?", bookID, contract.CostSplitModeOwnership)
	return err
}

func writeParticipants(c *app.Ctx, bookID string, input []contract.CostBookParticipantInput, existing map[string]rosterPerson, listed map[string]bool) error {
	for id, p := range existing {
		if !listed[id] {
			if _, err := db.Delete[row.CostBookParticipant](c.DB, "WHERE id = ?", p.RowID); err != nil {
				return err
			}
		}
	}
	// Two passes keep a swap of names between two people from meeting the unique index half way.
	for _, item := range input {
		if item.UserID == nil && item.ParticipantID != nil {
			if _, err := db.Update[row.CostBookParticipant](c.DB, db.Set{"name": *item.ParticipantID}, "WHERE id = ?", *item.ParticipantID); err != nil {
				return err
			}
		}
	}
	for sortOrder, item := range input {
		archived := or(item.Archived, false)
		set := db.Set{"sort_order": sortOrder}
		id := cmp.Or(or(item.UserID, ""), or(item.ParticipantID, ""))
		person, known := existing[id]
		// Somebody archived already keeps the date.
		switch {
		case !archived:
			set["archived_at"] = nil
		case !person.Archived:
			set["archived_at"] = c.Instant()
		}
		var err error
		switch {
		case known:
			if item.UserID == nil {
				set["name"] = or(item.Name, or(person.Name, ""))
			}
			_, err = db.Update[row.CostBookParticipant](c.DB, set, "WHERE id = ?", person.RowID)
		default:
			set["book_id"], set["user_id"] = bookID, item.UserID
			if item.UserID == nil {
				set["name"] = item.Name
			}
			_, err = db.Insert[row.CostBookParticipant](c.DB, set)
		}
		if err != nil {
			return err
		}
	}
	return nil
}
