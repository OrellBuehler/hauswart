import type { endpoints } from "#lib/api/registry.ts";
import { inTurn, withNoteHtml } from "#lib/server/docs/note-html.ts";
import { refreshOdometerReaders } from "#lib/server/vehicles/odometer.ts";
import {
  createTireSet,
  deleteTireSet,
  getTireSet,
  listTireSets,
  measureTread,
  mountTireSet,
  updateTireSet,
} from "#lib/server/vehicles/tires.ts";
import type { Handler } from "../bind";
import { wireTireSet, wireTireSetDetail } from "../wire";

const withHtml = (set: Parameters<typeof wireTireSet>[0], today: string) =>
  withNoteHtml(wireTireSet(set, today), { notesHtml: set.notes });

const detailOf = (
  set: Parameters<typeof wireTireSetDetail>[0],
  today: string,
) => withNoteHtml(wireTireSetDetail(set, today), { notesHtml: set.notes });

export const list: Handler<typeof endpoints.tireSetsList> = async ({
  ctx,
  params,
  query,
}) => {
  const { cursor, limit, includeRetired } = query;
  const page = listTireSets(
    ctx,
    params.id,
    { includeRetired },
    { cursor, limit },
  );
  return {
    items: await inTurn(page.items, (s) => withHtml(s, ctx.today)),
    nextCursor: page.nextCursor,
  };
};

export const create: Handler<typeof endpoints.tireSetsCreate> = ({
  ctx,
  params,
  body,
}) => detailOf(createTireSet(ctx, params.id, body), ctx.today);

export const get: Handler<typeof endpoints.tireSetsGet> = ({ ctx, params }) =>
  detailOf(getTireSet(ctx, params.id), ctx.today);

export const update: Handler<typeof endpoints.tireSetsUpdate> = ({
  ctx,
  params,
  body,
}) => detailOf(updateTireSet(ctx, params.id, body), ctx.today);

export const remove: Handler<typeof endpoints.tireSetsDelete> = async ({
  ctx,
  params,
}) => {
  const { assetId } = getTireSet(ctx, params.id);
  deleteTireSet(ctx, params.id);
  // The readings its events wrote are gone: the tasks that count on the odometer follow.
  await refreshOdometerReaders(ctx, assetId);
  return null;
};

export const mount: Handler<typeof endpoints.tireSetsMount> = async ({
  ctx,
  params,
  body,
}) => {
  const set = mountTireSet(ctx, params.id, params.setId, body, ctx.user.id);
  if (body.odometer !== undefined) await refreshOdometerReaders(ctx, params.id);
  return detailOf(set, ctx.today);
};

export const tread: Handler<typeof endpoints.tireSetsTread> = async ({
  ctx,
  params,
  body,
}) => {
  const set = measureTread(ctx, params.id, body, ctx.user.id);
  if (body.odometer !== undefined) {
    await refreshOdometerReaders(ctx, set.assetId);
  }
  return detailOf(set, ctx.today);
};
