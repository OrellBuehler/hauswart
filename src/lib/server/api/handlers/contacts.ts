import type { endpoints } from "#lib/api/registry.ts";
import {
  createContact,
  deleteContact,
  getContactDetail,
  linkAssetContact,
  listAssetContacts,
  listContacts,
  unlinkAssetContact,
  updateContact,
} from "#lib/server/contacts/contacts.ts";
import { withNoteHtml } from "#lib/server/docs/note-html.ts";
import type { Handler } from "../bind";
import { wireAssetContact, wireContact } from "../wire";

const withHtml = (c: Parameters<typeof wireContact>[0]) =>
  withNoteHtml(wireContact(c), { notesHtml: c.notes });

export const list: Handler<typeof endpoints.contactsList> = ({
  ctx,
  query,
}) => {
  const { cursor, limit, ...filter } = query;
  const page = listContacts(ctx, filter, { cursor, limit });
  return { items: page.items.map(wireContact), nextCursor: page.nextCursor };
};

export const create: Handler<typeof endpoints.contactsCreate> = ({
  ctx,
  body,
}) => withHtml(createContact(ctx, body));

export const get: Handler<typeof endpoints.contactsGet> = async ({
  ctx,
  params,
}) => {
  const detail = getContactDetail(ctx, params.id);
  return { ...(await withHtml(detail)), assets: detail.assets };
};

export const update: Handler<typeof endpoints.contactsUpdate> = ({
  ctx,
  params,
  body,
}) => withHtml(updateContact(ctx, params.id, body));

export const remove: Handler<typeof endpoints.contactsDelete> = ({
  ctx,
  params,
}) => {
  deleteContact(ctx, params.id);
  return null;
};

export const listForAsset: Handler<typeof endpoints.assetContactsList> = ({
  ctx,
  params,
  query,
}) => {
  const page = listAssetContacts(ctx, params.id, query);
  return {
    items: page.items.map(wireAssetContact),
    nextCursor: page.nextCursor,
  };
};

export const link: Handler<typeof endpoints.assetContactsLink> = ({
  ctx,
  params,
  body,
}) => wireAssetContact(linkAssetContact(ctx, params.id, body));

export const unlink: Handler<typeof endpoints.assetContactsUnlink> = ({
  ctx,
  params,
}) => {
  unlinkAssetContact(ctx, params.id, params.linkId);
  return null;
};
