import { z } from "zod";
import { ASSET_CONTACT_ROLES, CONTACT_KINDS } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { Contact } from "../../../src/lib/api/schemas/contacts";
import { changes, need } from "../changes";
import { moreHint, plural } from "../format";
import { clearable, int, oneOf, text } from "../input";
import { defineTool } from "../tool";
import { attachmentRows } from "./attachments";
import { resolveContact } from "./resolve";

const contactRow = (c: Contact) => ({
  id: c.id,
  name: c.name,
  kind: c.kind,
  company: c.company,
  phone: c.phone,
  email: c.email,
  emergency: c.emergency ? true : null,
});

export const listContacts = defineTool({
  name: "list_contacts",
  title: "List contacts",
  description:
    "Tradespeople, service lines, property management, emergency numbers and neighbours with phone and e-mail. Filter by kind (installer, property_mgmt, manufacturer_support, emergency, utility, insurance, neighbor, seller, other), emergency: true, or q (name, company, e-mail, phone). Read one with get_contact.",
  mode: "read",
  input: {
    kind: z.enum(CONTACT_KINDS).optional(),
    emergency: z.boolean().optional(),
    q: z.string().trim().optional(),
    limit: int.default(50),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    const page = await ctx.api.call(endpoints.contactsList, {
      query: {
        kind: args.kind,
        emergency:
          args.emergency === undefined
            ? undefined
            : args.emergency
              ? "true"
              : "false",
        q: args.q,
        cursor: args.cursor,
        limit: args.limit,
      },
    });
    return {
      summary: `${plural(page.items.length, "contact")}.${moreHint(page.nextCursor)}`,
      data: {
        contacts: page.items.map(contactRow),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const getContact = defineTool({
  name: "get_contact",
  title: "Get a contact",
  description:
    "One contact in full: phone, e-mail, website, address, notes, whether it is an emergency contact, and the names of attached files. contact is the id or the name.",
  mode: "read",
  input: {
    contact: z.string().describe("Contact id or name"),
  },
  async handler({ contact: ref }, ctx) {
    const contact = await resolveContact(ctx, ref);
    const attachments = await attachmentRows(ctx, "contact", contact.id);
    return {
      summary: `${contact.name}${contact.company ? `, ${contact.company}` : ""} (${contact.kind}).`,
      data: {
        ...contactRow(contact),
        url: contact.url,
        address: contact.address,
        notes: contact.notes,
        attachments,
      },
    };
  },
});

export const saveContact = defineTool({
  name: "save_contact",
  title: "Create or change a contact",
  description:
    "Without contact creates a contact (name required); with contact (id or name) changes only the fields passed, null clears one. kind as in list_contacts. emergency puts it among the emergency contacts, guestVisible on the guest link.",
  mode: "create",
  input: {
    contact: text,
    name: text,
    kind: oneOf(CONTACT_KINDS).optional(),
    company: clearable,
    phone: clearable,
    email: text,
    url: text,
    address: clearable,
    notes: clearable.describe("Markdown"),
    emergency: z.boolean().optional(),
    guestVisible: z.boolean().optional(),
  },
  async handler({ contact, ...fields }, ctx) {
    const saved = contact
      ? await ctx.api.call(endpoints.contactsUpdate, {
          params: { id: (await resolveContact(ctx, contact)).id },
          body: changes(fields),
        })
      : await ctx.api.call(endpoints.contactsCreate, {
          body: { ...fields, name: need(fields.name, "name", "a contact") },
        });
    return {
      summary: `${contact ? "Saved" : "Created"} the contact ${saved.name}.`,
      data: {
        ...contactRow(saved),
        url: saved.url,
        address: saved.address,
        notes: saved.notes,
      },
    };
  },
});

export const linkContact = defineTool({
  name: "link_contact",
  title: "Link a contact to an asset",
  description:
    "Links a contact (id or name) to an asset (id or name) in a role: support, installer, seller, service or other (default). remove: true takes the link away (every role unless role is given). get_asset lists an asset's contacts.",
  mode: "update",
  input: {
    contact: z.string(),
    asset: z.string(),
    role: z.enum(ASSET_CONTACT_ROLES).optional(),
    remove: z.boolean().optional(),
  },
  async handler({ contact: contactRef, asset: assetRef, role, remove }, ctx) {
    const [contact, asset] = await Promise.all([
      resolveContact(ctx, contactRef),
      ctx.resolveAsset(assetRef),
    ]);
    const { items } = await ctx.api.call(endpoints.assetContactsList, {
      params: { id: asset.id },
      query: { limit: 200 },
    });
    const links = items.filter(
      (l) => l.contactId === contact.id && (!role || l.role === role),
    );
    if (remove) {
      for (const link of links) {
        await ctx.api.call(endpoints.assetContactsUnlink, {
          params: { id: asset.id, linkId: link.id },
        });
      }
    } else if (!links.some((l) => l.role === (role ?? "other"))) {
      await ctx.api.call(endpoints.assetContactsLink, {
        params: { id: asset.id },
        body: { contactId: contact.id, role },
      });
    }
    return {
      summary: remove
        ? `${contact.name} is no longer linked to ${asset.name}${role ? ` as ${role}` : ""}.`
        : `${contact.name} is linked to ${asset.name} as ${role ?? "other"}.`,
      data: { contactId: contact.id, assetId: asset.id },
    };
  },
});

export const contactTools = [
  listContacts,
  getContact,
  saveContact,
  linkContact,
];
