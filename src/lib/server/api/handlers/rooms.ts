import type { endpoints } from "#lib/api/registry.ts";
import { withNoteHtml } from "#lib/server/docs/note-html.ts";
import { importAreas as importAreasAsRooms } from "#lib/server/rooms/areas.ts";
import {
  createRoom,
  deleteRoom,
  getRoom,
  listRooms,
  updateRoom,
} from "#lib/server/rooms/rooms.ts";
import type { Handler } from "../bind";
import { wireRoom } from "../wire";

const withHtml = (room: Parameters<typeof wireRoom>[0]) =>
  withNoteHtml(wireRoom(room), { notesHtml: room.notes });

export const list: Handler<typeof endpoints.roomsList> = ({ ctx, query }) => {
  const page = listRooms(ctx, query);
  return { items: page.items.map(wireRoom), nextCursor: page.nextCursor };
};

export const create: Handler<typeof endpoints.roomsCreate> = ({ ctx, body }) =>
  withHtml(createRoom(ctx, body));

export const get: Handler<typeof endpoints.roomsGet> = ({ ctx, params }) =>
  withHtml(getRoom(ctx, params.id));

export const update: Handler<typeof endpoints.roomsUpdate> = ({
  ctx,
  params,
  body,
}) => withHtml(updateRoom(ctx, params.id, body));

export const remove: Handler<typeof endpoints.roomsDelete> = ({
  ctx,
  params,
}) => {
  deleteRoom(ctx, params.id);
  return null;
};

export const importAreas: Handler<typeof endpoints.roomsImportAreas> = async ({
  ctx,
  body,
}) => ({
  items: (
    await importAreasAsRooms(ctx, body.kind, ctx.user.id, body.areaIds)
  ).map((item) => ({
    ...item,
    room: item.room ? wireRoom(item.room) : null,
  })),
});
