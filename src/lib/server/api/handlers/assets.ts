import type { endpoints } from "#lib/api/registry.ts";
import {
  createAsset,
  deleteAsset,
  getAsset,
  getAssetByQr,
  listAssets,
  updateAsset,
} from "#lib/server/assets/assets.ts";
import { withNoteHtml } from "#lib/server/docs/note-html.ts";
import type { Handler } from "../bind";
import { wireAsset } from "../wire";

const detailOf = (asset: Parameters<typeof wireAsset>[0]) =>
  withNoteHtml(wireAsset(asset), { notesHtml: asset.notes });

export const list: Handler<typeof endpoints.assetsList> = ({ ctx, query }) => {
  const { cursor, limit, ...filter } = query;
  const page = listAssets(ctx, filter, { cursor, limit });
  return { items: page.items.map(wireAsset), nextCursor: page.nextCursor };
};

export const create: Handler<typeof endpoints.assetsCreate> = ({ ctx, body }) =>
  detailOf(createAsset(ctx, body));

export const get: Handler<typeof endpoints.assetsGet> = ({ ctx, params }) =>
  detailOf(getAsset(ctx, params.id));

export const byQr: Handler<typeof endpoints.assetsByQr> = ({ ctx, params }) =>
  detailOf(getAssetByQr(ctx, params.qrSlug));

export const update: Handler<typeof endpoints.assetsUpdate> = ({
  ctx,
  params,
  body,
}) => detailOf(updateAsset(ctx, params.id, body));

export const remove: Handler<typeof endpoints.assetsDelete> = ({
  ctx,
  params,
}) => {
  deleteAsset(ctx, params.id);
  return null;
};
