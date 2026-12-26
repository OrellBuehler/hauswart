package mcp

import (
	"cmp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func contactRow(c contract.Contact) row {
	return row{
		{"id", c.ID},
		{"name", c.Name},
		{"kind", c.Kind},
		{"company", c.Company},
		{"phone", c.Phone},
		{"email", c.Email},
		{"emergency", flag(c.Emergency)},
	}
}

func contactDetail(c contract.Contact) row {
	return contactRow(c).with(entry{"url", c.URL}, entry{"address", c.Address}, entry{"notes", c.Notes})
}

var listContacts = &tool{
	name:        "list_contacts",
	title:       "List contacts",
	description: "Tradespeople, service lines, property management, emergency numbers and neighbours with phone and e-mail. Filter by kind (installer, property_mgmt, manufacturer_support, emergency, utility, insurance, neighbor, seller, other), emergency: true, or q (name, company, e-mail, phone). Read one with get_contact.",
	mode:        reading,
	input: fields{
		{"kind", enum(contract.ContactKinds...).opt()},
		{"emergency", boolean().opt()},
		{"q", str().trim().opt()},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Kind      *string `json:"kind"`
		Emergency *bool   `json:"emergency"`
		Q         *string `json:"q"`
		Limit     int64   `json:"limit"`
		Cursor    *string `json:"cursor"`
	}) (result, error) {
		page, err := get(s, contract.OpContactsList, query{"kind": in.Kind, "emergency": in.Emergency, "q": in.Q, "cursor": in.Cursor, "limit": in.Limit})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "contact") + "." + moreHint(page.NextCursor),
			data:    row{{"contacts", rows(page.Items, contactRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var getContact = &tool{
	name:        "get_contact",
	title:       "Get a contact",
	description: "One contact in full: phone, e-mail, website, address, notes, whether it is an emergency contact, and the names of attached files. contact is the id or the name.",
	mode:        reading,
	input:       fields{{"contact", str().desc("Contact id or name")}},
	run: handle(func(s *session, in struct {
		Contact string `json:"contact"`
	}) (result, error) {
		contact, err := s.resolveContact(in.Contact)
		if err != nil {
			return result{}, err
		}
		attachments, err := s.attachmentRows("contact", contact.ID)
		if err != nil {
			return result{}, err
		}
		summary := contact.Name
		if c := contact.Company; c != nil && *c != "" {
			summary += ", " + *c
		}
		return result{
			summary: summary + " (" + contact.Kind + ").",
			data:    contactDetail(contact).with(entry{"attachments", attachments}),
		}, nil
	}),
}

var saveContact = &tool{
	name:        "save_contact",
	title:       "Create or change a contact",
	description: "Without contact creates a contact (name required); with contact (id or name) changes only the fields passed, null clears one. kind as in list_contacts. emergency puts it among the emergency contacts, guestVisible on the guest link.",
	mode:        creating,
	input: fields{
		{"contact", text()},
		{"name", text()},
		{"kind", oneOf(contract.ContactKinds...).opt()},
		{"company", clearable()},
		{"phone", clearable()},
		{"email", text()},
		{"url", text()},
		{"address", clearable()},
		{"notes", clearable().desc("Markdown")},
		{"emergency", boolean().opt()},
		{"guestVisible", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Contact      string             `json:"contact,omitzero"`
		Name         *string            `json:"name,omitzero"`
		Kind         *string            `json:"kind,omitzero"`
		Company      schema.Opt[string] `json:"company,omitzero"`
		Phone        schema.Opt[string] `json:"phone,omitzero"`
		Email        *string            `json:"email,omitzero"`
		URL          *string            `json:"url,omitzero"`
		Address      schema.Opt[string] `json:"address,omitzero"`
		Notes        schema.Opt[string] `json:"notes,omitzero"`
		Emergency    *bool              `json:"emergency,omitzero"`
		GuestVisible *bool              `json:"guestVisible,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "contact")
		if err != nil {
			return result{}, err
		}
		var saved contract.Contact
		verb := "Created"
		if in.Contact != "" {
			verb = "Saved"
			id, err := s.contactID(in.Contact)
			if err != nil {
				return result{}, err
			}
			if b, err = changes(b); err != nil {
				return result{}, err
			}
			saved, err = send(s, contract.OpContactsUpdate, b, id)
			if err != nil {
				return result{}, err
			}
		} else {
			if _, err := need(in.Name, "name", "a contact"); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpContactsCreate, b); err != nil {
				return result{}, err
			}
		}
		return result{summary: verb + " the contact " + saved.Name + ".", data: contactDetail(saved)}, nil
	}),
}

var linkContact = &tool{
	name:        "link_contact",
	title:       "Link a contact to an asset",
	description: "Links a contact (id or name) to an asset (id or name) in a role: support, installer, seller, service or other (default). remove: true takes the link away (every role unless role is given). get_asset lists an asset's contacts.",
	mode:        updating,
	input: fields{
		{"contact", str()},
		{"asset", str()},
		{"role", enum(contract.AssetContactRoles...).opt()},
		{"remove", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Contact string `json:"contact"`
		Asset   string `json:"asset"`
		Role    string `json:"role"`
		Remove  bool   `json:"remove"`
	}) (result, error) {
		contact, err := s.resolveContact(in.Contact)
		if err != nil {
			return result{}, err
		}
		asset, err := s.resolveAsset(in.Asset)
		if err != nil {
			return result{}, err
		}
		page, err := get(s, contract.OpAssetContactsList, query{"limit": 200}, asset.ID)
		if err != nil {
			return result{}, err
		}
		links := slices.DeleteFunc(page.Items, func(l contract.AssetContact) bool {
			return l.ContactID != contact.ID || in.Role != "" && l.Role != in.Role
		})
		role := cmp.Or(in.Role, "other")
		if in.Remove {
			for _, link := range links {
				if _, err := get(s, contract.OpAssetContactsUnlink, nil, asset.ID, link.ID); err != nil {
					return result{}, err
				}
			}
		} else if !slices.ContainsFunc(links, func(l contract.AssetContact) bool { return l.Role == role }) {
			b := body{"contactId": contact.ID}
			if _, err := send(s, contract.OpAssetContactsLink, b.set("role", in.Role), asset.ID); err != nil {
				return result{}, err
			}
		}
		summary := contact.Name + " is linked to " + asset.Name + " as " + role + "."
		if in.Remove {
			summary = contact.Name + " is no longer linked to " + asset.Name
			if in.Role != "" {
				summary += " as " + in.Role
			}
			summary += "."
		}
		return result{summary: summary, data: row{{"contactId", contact.ID}, {"assetId", asset.ID}}}, nil
	}),
}
