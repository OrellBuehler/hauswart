package mcp

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Records found by their id or by what a person calls them.

func sameLower(a, b string) bool {
	return strings.ToLower(schema.Trim(a)) == strings.ToLower(schema.Trim(b))
}

func lowerIs(a *string, b string) bool { return a != nil && sameLower(*a, b) }

// resolve finds a record: by id first, then by searching. The exact matches of a search win over the loose ones; a
// search whose text had to be cut short has exact matches only.
func resolve[T any](s *session, what, give, ref string,
	get func(id string) (T, error), search func(q string) ([]T, error), exact func(T, string) bool, label func(T) (name, id string),
) (T, error) {
	var none T
	wanted, err := searchText(give, ref)
	if err != nil {
		return none, err
	}
	if schema.Len(wanted.text) <= 64 {
		found, err := get(wanted.text)
		if err == nil || !isNotFound(err) {
			return found, err
		}
	}
	items, err := search(wanted.q)
	if err != nil {
		return none, err
	}
	var hits []T
	for _, item := range items {
		if exact(item, wanted.text) {
			hits = append(hits, item)
		}
	}
	if len(hits) == 0 && !wanted.cut {
		hits = items
	}
	return match(what, ref, hits, func(T) bool { return true },
		func(item T) string {
			name, id := label(item)
			return name + " (" + id + ")"
		},
		func() error { return notFound("No %s matches \"%s\".", strings.ToLower(what), ref) })
}

// resolveContact is a contact by id, name or company.
func (s *session) resolveContact(ref string) (contract.Contact, error) {
	return resolve(s, "Contact", "give the contact's id, name or company", ref,
		func(id string) (contract.Contact, error) {
			c, err := get(s, contract.OpContactsGet, nil, id)
			return c.Contact, err
		},
		func(q string) ([]contract.Contact, error) {
			page, err := get(s, contract.OpContactsList, query{"q": q, "limit": 50})
			return page.Items, err
		},
		func(c contract.Contact, text string) bool { return sameLower(c.Name, text) || lowerIs(c.Company, text) },
		func(c contract.Contact) (string, string) { return c.Name, c.ID })
}

// resolvePart is a spare part by id, name or part number.
func (s *session) resolvePart(ref string) (contract.Part, error) {
	return resolve(s, "Part", "give the part's id, name or part number", ref,
		func(id string) (contract.Part, error) {
			p, err := get(s, contract.OpPartsGet, nil, id)
			return p.Part, err
		},
		func(q string) ([]contract.Part, error) {
			page, err := get(s, contract.OpPartsList, query{"q": q, "limit": 50})
			return page.Items, err
		},
		func(p contract.Part, text string) bool { return sameLower(p.Name, text) || lowerIs(p.PartNumber, text) },
		func(p contract.Part) (string, string) { return p.Name, p.ID })
}

// resolvePolicy is an insurance policy by id, title or policy number; archived ones are looked at when no active one
// matches.
func (s *session) resolvePolicy(ref string) (contract.InsurancePolicy, error) {
	exact := func(p contract.InsurancePolicy, text string) bool {
		return sameLower(p.Title, text) || lowerIs(p.PolicyNumber, text)
	}
	return resolve(s, "Insurance policy", "give the policy's id, title or policy number", ref,
		func(id string) (contract.InsurancePolicy, error) {
			return get(s, contract.OpInsurancePoliciesGet, nil, id)
		},
		func(q string) ([]contract.InsurancePolicy, error) {
			wanted := schema.Trim(ref)
			for _, archived := range []any{nil, "true"} {
				page, err := get(s, contract.OpInsurancePoliciesList, query{"q": q, "archived": archived, "limit": 50})
				if err != nil {
					return nil, err
				}
				items := page.Items
				if len(q) < len(wanted) {
					items = slices.DeleteFunc(items, func(p contract.InsurancePolicy) bool { return !exact(p, wanted) })
				}
				if len(items) > 0 {
					return items, nil
				}
			}
			return nil, nil
		}, exact,
		func(p contract.InsurancePolicy) (string, string) { return p.Title, p.ID })
}

// resolveTask is a task by id or title; archived tasks are not looked at when searching by title.
func (s *session) resolveTask(ref string) (contract.Task, error) {
	return resolve(s, "Task", "give the task's id or title", ref,
		func(id string) (contract.Task, error) {
			t, err := get(s, contract.OpTasksGet, nil, id)
			return t.Task, err
		},
		func(q string) ([]contract.Task, error) {
			page, err := get(s, contract.OpTasksList, query{"q": q, "limit": 50})
			return page.Items, err
		},
		func(t contract.Task, text string) bool { return sameLower(t.Title, text) },
		func(t contract.Task) (string, string) { return t.Title, t.ID })
}

// The ids behind the references a record takes.
func (s *session) roomID(ref string) (string, error) {
	room, err := s.resolveRoom(ref)
	return room.ID, err
}

func (s *session) assetID(ref string) (string, error) {
	asset, err := s.resolveAsset(ref)
	return asset.ID, err
}

func (s *session) contactID(ref string) (string, error) {
	contact, err := s.resolveContact(ref)
	return contact.ID, err
}

func (s *session) vehicleID(ref string) (string, error) {
	vehicle, err := s.resolveVehicle(ref)
	return vehicle.ID, err
}

func (s *session) bookID(ref string) (string, error) {
	book, err := s.resolveBook(ref)
	return book.ID, err
}

func (s *session) taskID(ref string) (string, error) {
	task, err := s.resolveTask(ref)
	return task.ID, err
}
