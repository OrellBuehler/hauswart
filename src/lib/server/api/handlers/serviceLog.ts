import type { endpoints } from "#lib/api/registry.ts";
import { inTurn, withNoteHtml } from "#lib/server/docs/note-html.ts";
import {
  createEntry,
  deleteEntry,
  getAssetEntry,
  listAssetEntries,
  listServiceLog,
  updateEntry,
} from "#lib/server/service-log/service-log.ts";
import { refreshOdometerReaders } from "#lib/server/vehicles/odometer.ts";
import type { Handler } from "../bind";
import { wireServiceLogEntry } from "../wire";

const withHtml = (entry: Parameters<typeof wireServiceLogEntry>[0]) =>
  withNoteHtml(wireServiceLogEntry(entry), {
    descriptionHtml: entry.descriptionMd,
  });

export const listAll: Handler<typeof endpoints.serviceLogList> = ({
  ctx,
  query,
}) => {
  const { cursor, limit, ...filter } = query;
  const page = listServiceLog(ctx, filter, { cursor, limit });
  return {
    items: page.items.map(wireServiceLogEntry),
    nextCursor: page.nextCursor,
  };
};

export const listForAsset: Handler<
  typeof endpoints.assetServiceLogList
> = async ({ ctx, params, query }) => {
  const { cursor, limit, ...filter } = query;
  const page = listAssetEntries(ctx, params.id, filter, { cursor, limit });
  return {
    items: await inTurn(page.items, withHtml),
    nextCursor: page.nextCursor,
  };
};

export const create: Handler<typeof endpoints.assetServiceLogCreate> = async ({
  ctx,
  params,
  body,
}) => {
  const entry = createEntry(ctx, params.id, body, ctx.user.id);
  // An odometer value is a reading: the tasks that count on the odometer follow at once.
  if (entry.odometer !== null) await refreshOdometerReaders(ctx, entry.assetId);
  return withHtml(entry);
};

export const get: Handler<typeof endpoints.assetServiceLogGet> = ({
  ctx,
  params,
}) => withHtml(getAssetEntry(ctx, params.id, params.entryId));

export const update: Handler<typeof endpoints.assetServiceLogUpdate> = async ({
  ctx,
  params,
  body,
}) => {
  const entry = updateEntry(ctx, params.id, params.entryId, body, ctx.user.id);
  if (body.odometer !== undefined || entry.odometer !== null) {
    await refreshOdometerReaders(ctx, entry.assetId);
  }
  return withHtml(entry);
};

export const remove: Handler<typeof endpoints.assetServiceLogDelete> = async ({
  ctx,
  params,
}) => {
  const had = getAssetEntry(ctx, params.id, params.entryId).odometer !== null;
  deleteEntry(ctx, params.id, params.entryId);
  if (had) await refreshOdometerReaders(ctx, params.id);
  return null;
};
