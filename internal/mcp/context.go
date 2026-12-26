package mcp

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// session is what a tool call works with.
type session struct {
	ctx       context.Context
	api       *client
	me        contract.User
	scopes    []string
	household contract.Household
	now       func() int64
	newKey    func() string
}

// today is the date in the household's time zone.
func (s *session) today() string { return dates.LocalDate(s.household.Timezone, s.now()) }

// users are the household's members, in the directory's order. Looked up on demand: people are added rarely.
func (s *session) users() ([]contract.DirectoryUser, error) {
	page, err := get(s, contract.OpUsersDirectory, nil)
	return page.Items, err
}

func userNames(users []contract.DirectoryUser) map[string]string {
	names := make(map[string]string, len(users))
	for _, u := range users {
		names[u.ID] = u.DisplayName
	}
	return names
}

// nameKey is the key two names are compared by: composed and lower case, as the app compares the names of cost books,
// tags and people.
func nameKey(name string) string {
	// JavaScript keeps the dot of a capital İ; Go would drop it.
	return strings.ToLower(strings.ReplaceAll(norm.NFC.String(schema.Trim(name)), "İ", "i̇"))
}

func sameName(a, b string) bool { return nameKey(a) == nameKey(b) }

func samePtr(a *string, b string) bool { return a != nil && sameName(*a, b) }

// ambiguous is the refusal for a name that fits several: it lists them with their ids.
func ambiguous(kind, ref string, names []string) error {
	return invalid("%s \"%s\" is ambiguous; use the id. Candidates: %s", kind, ref, strings.Join(names, ", "))
}

// match picks the one item of a list that ref names, by its id or one of its names.
func match[T any](kind, ref string, items []T, is func(T) bool, label func(T) string, missing func() error) (T, error) {
	var hits []T
	for _, item := range items {
		if is(item) {
			hits = append(hits, item)
		}
	}
	var none T
	switch len(hits) {
	case 1:
		return hits[0], nil
	case 0:
		return none, missing()
	}
	labels := make([]string, len(hits))
	for i, hit := range hits {
		labels[i] = label(hit)
	}
	return none, ambiguous(kind, ref, labels)
}

func joined[T any](items []T, name func(T) string) string {
	names := make([]string, len(items))
	for i, item := range items {
		names[i] = name(item)
	}
	return strings.Join(names, ", ")
}

func orNone(list string) string {
	if list == "" {
		return "none"
	}
	return list
}

func (s *session) rooms() ([]contract.Room, error) {
	return all(s, contract.OpRoomsList, query{"limit": 200})
}

// resolveRoom is a room by id, slug or name.
func (s *session) resolveRoom(ref string) (contract.Room, error) {
	rooms, err := s.rooms()
	if err != nil {
		return contract.Room{}, err
	}
	return match("Room", ref, rooms,
		func(r contract.Room) bool { return r.ID == ref || sameName(r.Slug, ref) || sameName(r.Name, ref) },
		func(r contract.Room) string { return r.Name + " (" + r.ID + ")" },
		func() error {
			return notFound("No room \"%s\". Known rooms: %s.", ref, orNone(joined(rooms, func(r contract.Room) string { return r.Name })))
		})
}

// resolveAsset is an asset by id, name or, for a vehicle, plate (the API searches names, models, manufacturers and
// plates, not slugs).
func (s *session) resolveAsset(ref string) (contract.Asset, error) {
	search, err := searchText("give the asset's id, name or, for a vehicle, plate", ref)
	if err != nil {
		return contract.Asset{}, err
	}
	if schema.Len(search.text) <= 64 {
		asset, err := get(s, contract.OpAssetsGet, nil, search.text)
		if err == nil || !isNotFound(err) {
			return asset, err
		}
	}
	page, err := get(s, contract.OpAssetsList, query{"q": search.q, "limit": 50})
	if err != nil {
		return contract.Asset{}, err
	}
	hits := slices.DeleteFunc(slices.Clone(page.Items), func(a contract.Asset) bool {
		return !sameName(a.Name, search.text) && !sameName(a.Slug, search.text)
	})
	// A plate is short: a reference that had to be cut is a name or nothing.
	if len(hits) == 0 && !search.cut {
		if hits, err = s.byPlate(search.text, page.Items); err != nil {
			return contract.Asset{}, err
		}
	}
	return match("Asset", ref, hits, func(contract.Asset) bool { return true },
		func(a contract.Asset) string { return a.Name + " (" + a.ID + ")" },
		func() error { return notFound("No asset matches \"%s\".", ref) })
}

// plateKey is a plate for comparing: no case, spaces or punctuation.
func plateKey(plate string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return r
		}
		return -1
	}, strings.ToLower(plate))
}

// byPlate is the vehicle whose plate is ref (spaces, dashes and case do not matter), else the loose matches of the search.
func (s *session) byPlate(ref string, loose []contract.Asset) ([]contract.Asset, error) {
	plate := plateKey(ref)
	if plate == "" {
		return loose, nil
	}
	page, err := get(s, contract.OpAssetsList, query{"kind": "vehicle", "limit": 200})
	if err != nil {
		return nil, err
	}
	var hits []contract.Asset
	for _, v := range page.Items {
		if v.Vehicle != nil && v.Vehicle.Plate != nil && *v.Vehicle.Plate != "" && plateKey(*v.Vehicle.Plate) == plate {
			hits = append(hits, v)
		}
	}
	if len(hits) > 0 {
		return hits, nil
	}
	return loose, nil
}

// resolveUser is a household member by `me`, id, display name or username.
func (s *session) resolveUser(ref string) (string, error) {
	if sameName("me", ref) {
		return s.me.ID, nil
	}
	users, err := s.users()
	if err != nil {
		return "", err
	}
	if slices.ContainsFunc(users, func(u contract.DirectoryUser) bool { return u.ID == ref }) {
		return ref, nil
	}
	hit, err := match("User", ref, users,
		func(u contract.DirectoryUser) bool { return sameName(u.DisplayName, ref) },
		func(u contract.DirectoryUser) string { return u.DisplayName + " (" + u.ID + ")" },
		func() error {
			return notFound("No household member \"%s\". Members: %s.", ref, joined(users, func(u contract.DirectoryUser) string { return u.DisplayName }))
		})
	return hit.ID, err
}

// books are all cost books, archived ones included.
func (s *session) books() ([]contract.CostBook, error) {
	return all(s, contract.OpCostBooksList, query{"limit": 200, "includeArchived": "true"})
}

// resolveBook is a cost book by id, slug or name.
func (s *session) resolveBook(ref string) (contract.CostBook, error) {
	books, err := s.books()
	if err != nil {
		return contract.CostBook{}, err
	}
	return match("Cost book", ref, books,
		func(b contract.CostBook) bool { return b.ID == ref || sameName(b.Slug, ref) || sameName(b.Name, ref) },
		func(b contract.CostBook) string { return b.Name + " (" + b.ID + ")" },
		func() error {
			return notFound("No cost book \"%s\". Known cost books: %s.", ref, orNone(joined(books, func(b contract.CostBook) string { return b.Name })))
		})
}

// defaultBook is the book an entry without a book goes into.
func (s *session) defaultBook() (contract.CostBook, error) {
	books, err := s.books()
	if err != nil {
		return contract.CostBook{}, err
	}
	if i := slices.IndexFunc(books, func(b contract.CostBook) bool { return b.IsDefault }); i >= 0 {
		return books[i], nil
	}
	return contract.CostBook{}, notFound("There is no default cost book.")
}

// resolveTag is a cost tag by id or name.
func (s *session) resolveTag(ref string) (contract.CostTag, error) {
	page, err := get(s, contract.OpCostTagsList, nil)
	if err != nil {
		return contract.CostTag{}, err
	}
	return match("Cost tag", ref, page.Items,
		func(t contract.CostTag) bool { return t.ID == ref || sameName(t.Name, ref) },
		func(t contract.CostTag) string { return t.Name + " (" + t.ID + ")" },
		func() error {
			return notFound("No cost tag \"%s\". Known cost tags: %s.", ref, orNone(joined(page.Items, func(t contract.CostTag) string { return t.Name })))
		})
}

// person is a person of a cost entry: a household member (id is the user id) or, in a group book, somebody outside the
// household (the participant id).
type person struct {
	id      string
	outside bool
}

// resolvePerson is a person of a book by `me`, id, name or username: in a group book one of its people, else a household
// member.
func (s *session) resolvePerson(ref string, book *contract.CostBook) (person, error) {
	var people []contract.CostBookParticipant
	if book != nil && book.Group != nil && *book.Group {
		people = book.Participants
	}
	if len(people) == 0 {
		id, err := s.resolveUser(ref)
		return person{id: id}, err
	}
	name := func(p contract.CostBookParticipant) string {
		if p.Name == nil {
			return ""
		}
		return *p.Name
	}
	is := func(p contract.CostBookParticipant) bool { return samePtr(p.Name, ref) }
	switch {
	case sameName("me", ref):
		is = func(p contract.CostBookParticipant) bool { return p.UserID != nil && *p.UserID == s.me.ID }
	case slices.ContainsFunc(people, func(p contract.CostBookParticipant) bool { return p.ID == ref }):
		is = func(p contract.CostBookParticipant) bool { return p.ID == ref }
	}
	hit, err := match("Person", ref, people, is,
		func(p contract.CostBookParticipant) string {
			where := "member"
			if p.Outside {
				where = "outside"
			}
			return name(p) + " (" + where + ", " + p.ID + ")"
		},
		func() error {
			return notFound("No person \"%s\" in the cost book \"%s\". People: %s.", ref, book.Name,
				joined(people, func(p contract.CostBookParticipant) string {
					label := name(p)
					if p.Name == nil {
						label = p.ID
					}
					if p.Outside {
						label += " (outside)"
					}
					if p.Archived {
						label += " (archived)"
					}
					return label
				}))
		})
	return person{hit.ID, hit.Outside}, err
}

// searchFor is a reference to a record (an id, a name, a plate) as the search text of a list call.
type searchFor struct {
	// text is the reference without the blanks around it, q what the API takes of it.
	text, q string
	// cut: text was longer than the API takes, so the hits are candidates that have to match text as a whole.
	cut bool
}

const maxSearch = 100

func searchText(give, ref string) (searchFor, error) {
	text := schema.Trim(ref)
	if text == "" {
		return searchFor{}, invalid("Nothing to look for: %s.", give)
	}
	q := head(text, maxSearch)
	return searchFor{text, q, len(q) < len(text)}, nil
}

// head is the start of a text, n units long as JavaScript counts them.
func head(text string, n int) string {
	for i, r := range text {
		if r > 0xffff {
			n -= 2
		} else {
			n--
		}
		if n < 0 {
			return text[:i]
		}
	}
	return text
}

func isNotFound(err error) bool {
	var e *apiError
	return errors.As(err, &e) && e.code == contract.ErrorCodeNotFound
}
