package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

const contactRefTaken = "A contact with this external reference already exists"

func wireContact(r row.Contact) contract.Contact { return wire[contract.Contact](r, "NotesHTML") }

func contactDetail(r row.Contact) contract.Contact {
	out := wireContact(r)
	out.NotesHTML = noteHTML(r.Notes)
	return out
}

func ListContacts(c *app.Ctx, q contract.ListContactsQuery) (contract.Page[contract.Contact], error) {
	var f db.Filter
	if q.Kind != nil {
		f.Add("kind = ?", *q.Kind)
	}
	if q.Emergency != nil {
		f.Add("emergency = ?", *q.Emergency)
	}
	if text := filled(q.Q); text != nil {
		p := likePattern(*text)
		f.Add(`lower(name) LIKE ? ESCAPE '\' OR lower(company) LIKE ? ESCAPE '\' OR lower(email) LIKE ? ESCAPE '\'
			OR lower(phone) LIKE ? ESCAPE '\'`, p, p, p, p)
	}
	contacts, err := db.List[row.Contact](c.DB, f.Where()+" ORDER BY sort_order, lower(name), id", f.Args...)
	if err != nil {
		return contract.Page[contract.Contact]{}, err
	}
	return paginate(contacts, q.Cursor, q.Limit, wireContact)
}

func getContact(c *app.Ctx, id string) (row.Contact, error) {
	r, err := db.Get[row.Contact](c.DB, id)
	if err != nil || r == nil {
		return row.Contact{}, orNotFound(err, "Contact")
	}
	return *r, nil
}

// GetContact is the contact with its asset links, by asset name then role.
func GetContact(c *app.Ctx, id string) (out contract.ContactDetail, err error) {
	r, err := getContact(c, id)
	if err != nil {
		return out, err
	}
	out.Contact = contactDetail(r)
	out.Assets, err = db.Query[contract.ContactDetailAsset](c.DB, `SELECT l.id, l.asset_id, a.name, l.role
		FROM asset_contacts l JOIN assets a ON a.id = l.asset_id
		WHERE l.contact_id = ? ORDER BY lower(a.name), l.role, l.id`, id)
	return out, err
}

func CreateContact(c *app.Ctx, in contract.CreateContactRequest) (contract.Contact, error) {
	r, err := db.Insert[row.Contact](c.DB, db.From(in))
	if db.IsUnique(err) {
		return contract.Contact{}, app.Conflict(contactRefTaken)
	}
	if err != nil {
		return contract.Contact{}, err
	}
	return contactDetail(r), nil
}

func UpdateContact(c *app.Ctx, id string, patch contract.UpdateContactRequest) (out contract.Contact, err error) {
	err = c.Tx(func() error {
		current, err := getContact(c, id)
		if err != nil {
			return err
		}
		if err := externalPair(patch.ExternalSource.Or(current.ExternalSource), patch.ExternalRef.Or(current.ExternalRef)); err != nil {
			return err
		}
		r, err := db.UpdateOne[row.Contact](c.DB, db.From(patch), "WHERE id = ?", id)
		if db.IsUnique(err) {
			return app.Conflict(contactRefTaken)
		}
		if err == nil {
			out = contactDetail(*r)
		}
		return err
	})
	return out, err
}

func externalPair(source, ref *string) error {
	if (source == nil) != (ref == nil) {
		return app.InvalidField("externalRef", "externalSource and externalRef go together")
	}
	return nil
}

// DeleteContact: links go with the contact; service log entries and defects keep their text and lose the link.
func DeleteContact(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		if err := deleteByID[row.Contact](c, id, "Contact"); err != nil {
			return err
		}
		return removeOwnedAttachments(c, "contact", id)
	})
}

type contactLink struct {
	Link    row.AssetContact
	Contact row.Contact
}

func contactLinks(c *app.Ctx, rest string, args ...any) ([]contactLink, error) {
	return db.Query[contactLink](c.DB, "SELECT "+row.AssetContactTable.Cols("l")+", "+row.ContactTable.Cols("k")+
		" FROM asset_contacts l JOIN contacts k ON k.id = l.contact_id "+rest, args...)
}

func wireContactLink(l contactLink) contract.AssetContact {
	return contract.AssetContact{ID: l.Link.ID, AssetID: l.Link.AssetID, ContactID: l.Link.ContactID, Role: l.Link.Role,
		Contact: wireContact(l.Contact)}
}

// ListAssetContacts is by the contact's sort order and name.
func ListAssetContacts(c *app.Ctx, assetID string, q contract.PaginationQuery) (contract.Page[contract.AssetContact], error) {
	var none contract.Page[contract.AssetContact]
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return none, err
	}
	links, err := contactLinks(c, "WHERE l.asset_id = ? ORDER BY k.sort_order, lower(k.name), l.role, l.id", assetID)
	if err != nil {
		return none, err
	}
	return paginate(links, q.Cursor, q.Limit, wireContactLink)
}

func LinkAssetContact(c *app.Ctx, assetID string, in contract.LinkAssetContactRequest) (out contract.AssetContact, err error) {
	err = c.Tx(func() error {
		if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
			return err
		}
		contact, err := getContact(c, in.ContactID)
		if err != nil {
			return err
		}
		set := db.From(in)
		set["asset_id"] = assetID
		link, err := db.Insert[row.AssetContact](c.DB, set)
		if db.IsUnique(err) {
			return app.Conflict("This contact is already linked to the asset in this role")
		}
		out = wireContactLink(contactLink{link, contact})
		return err
	})
	return out, err
}

func UnlinkAssetContact(c *app.Ctx, assetID, linkID string) error {
	n, err := db.Delete[row.AssetContact](c.DB, "WHERE id = ? AND asset_id = ?", linkID, assetID)
	if err != nil || n == 0 {
		return orNotFound(err, "Link")
	}
	return nil
}
