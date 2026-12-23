import { z } from "zod";
import { ASSET_KINDS } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { Asset } from "../../../src/lib/api/schemas/assets";
import { changes, need } from "../changes";
import { ToolError } from "../errors";
import { assetRow, moreHint, plural, taskRow } from "../format";
import { defineTool } from "../tool";
import { resolveVehicle, vehicleRef } from "./vehicles";

import { clearable as clearableText, date, int, text } from "../input";
const assetRef = z
  .string()
  .describe("Asset id, name or (vehicles) plate, from list_assets");

const fields = {
  kind: z
    .enum(ASSET_KINDS)
    .describe("device, plant, fixture, vehicle or other"),
  room: z.string().describe("Room id, slug or name"),
  vehicle: vehicleRef.describe(
    "The vehicle the asset belongs to, as an accessory (a roof box, a child seat): its id, name or plate. Not for vehicles themselves",
  ),
  category: z.string().describe("Free text, e.g. a type of appliance"),
  manufacturer: z.string(),
  model: z.string(),
  serialNumber: z.string(),
  barcode: z.string(),
  purchaseDate: date,
  installedDate: date,
  warrantyUntil: date,
  warrantyExtendedUntil: date,
  notes: z.string().describe("Markdown notes"),
  species: z.string().describe("Plants: species"),
  light: z.string().describe("Plants: light needs"),
  waterNotes: z.string().describe("Plants: watering notes"),
  showOnEmergency: z.boolean().describe("Show on the emergency page"),
};

/** The same fields for a patch: each may be omitted, and cleared with null (not kind and showOnEmergency). */
const clearable = <K extends keyof typeof fields>(...keys: K[]) =>
  Object.fromEntries(keys.map((k) => [k, fields[k].nullable().optional()])) as {
    [P in K]: z.ZodOptional<z.ZodNullable<(typeof fields)[P]>>;
  };

const detail = (a: Asset) => ({
  ...assetRow(a),
  slug: a.slug,
  serialNumber: a.serialNumber,
  barcode: a.barcode,
  purchaseDate: a.purchaseDate,
  installedDate: a.installedDate,
  showOnEmergency: a.showOnEmergency ? true : null,
  notes: a.notes,
  species: a.species,
  light: a.light,
  waterNotes: a.waterNotes,
});

export const listRooms = defineTool({
  name: "list_rooms",
  title: "List rooms",
  description:
    "All rooms of the household, in display order, with ids. Room names can be used wherever a tool takes a room.",
  mode: "read",
  input: {},
  async handler(_args, ctx) {
    const rooms = [];
    let cursor: string | undefined;
    do {
      const page = await ctx.api.call(endpoints.roomsList, {
        query: { cursor, limit: 200 },
      });
      rooms.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return {
      summary: plural(rooms.length, "room") + ".",
      data: {
        rooms: rooms.map((r) => ({
          id: r.id,
          name: r.name,
          slug: r.slug,
          notes: r.notes,
        })),
      },
    };
  },
});

export const saveRoom = defineTool({
  name: "save_room",
  title: "Create or rename a room",
  description:
    "Without room creates a room (name required); with room (id, slug or name) changes only the fields passed: name, notes (null clears) and sortOrder (its place in the list).",
  mode: "create",
  input: {
    room: text,
    name: text,
    notes: clearableText.describe("Markdown"),
    sortOrder: int.optional(),
  },
  async handler({ room, ...fields }, ctx) {
    const saved = room
      ? await ctx.api.call(endpoints.roomsUpdate, {
          params: { id: (await ctx.resolveRoom(room)).id },
          body: changes(fields),
        })
      : await ctx.api.call(endpoints.roomsCreate, {
          body: { ...fields, name: need(fields.name, "name", "a room") },
        });
    return {
      summary: `${room ? "Saved" : "Created"} the room ${saved.name}.`,
      data: {
        id: saved.id,
        name: saved.name,
        slug: saved.slug,
        notes: saved.notes,
      },
    };
  },
});

export const listAssets = defineTool({
  name: "list_assets",
  title: "List assets",
  description:
    "Devices, plants, fixtures, vehicles and other things in the household. Filter by kind, room (id, slug or name), vehicle (the accessories of that vehicle: id, name or plate) and q (text in name, model, manufacturer, serial, barcode). An accessory's row names its vehicle. Archived assets are hidden unless includeArchived.",
  mode: "read",
  input: {
    kind: fields.kind.optional(),
    room: fields.room.optional(),
    vehicle: fields.vehicle.optional(),
    q: z.string().trim().optional(),
    includeArchived: z.boolean().default(false),
    limit: int.default(50),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    const room = args.room ? await ctx.resolveRoom(args.room) : undefined;
    const vehicle = args.vehicle
      ? await resolveVehicle(ctx, args.vehicle)
      : undefined;
    const page = await ctx.api.call(endpoints.assetsList, {
      query: {
        kind: args.kind,
        roomId: room?.id,
        parentAssetId: vehicle?.id,
        q: args.q,
        includeArchived: args.includeArchived ? "true" : undefined,
        cursor: args.cursor,
        limit: args.limit,
      },
    });
    return {
      summary: `${plural(page.items.length, "asset")}.${moreHint(page.nextCursor)}`,
      data: { assets: page.items.map(assetRow), nextCursor: page.nextCursor },
    };
  },
});

export const getAsset = defineTool({
  name: "get_asset",
  title: "Get an asset",
  description:
    "One asset in full (model, serial number, purchase and warranty dates, notes) together with its tasks and their due state, its linked contacts and its spare parts.",
  mode: "read",
  input: { asset: assetRef },
  async handler({ asset: ref }, ctx) {
    const asset = await ctx.resolveAsset(ref);
    const [tasks, users, contacts, parts] = await Promise.all([
      ctx.api.call(endpoints.tasksList, {
        query: { assetId: asset.id, limit: 100 },
      }),
      ctx.users(),
      ctx.api.call(endpoints.assetContactsList, {
        params: { id: asset.id },
        query: { limit: 50 },
      }),
      ctx.api.call(endpoints.assetPartsList, {
        params: { id: asset.id },
        query: { limit: 50 },
      }),
    ]);
    return {
      summary: `${asset.name}${asset.roomName ? ` (${asset.roomName})` : ""}: ${plural(tasks.items.length, "task")}.`,
      data: {
        ...detail(asset),
        tasks: tasks.items.map((t) => taskRow(t, users)),
        tasksTruncated: tasks.nextCursor ? true : null,
        contacts: contacts.items.map((l) => ({
          id: l.contactId,
          name: l.contact.name,
          role: l.role,
          phone: l.contact.phone,
        })),
        parts: parts.items.map((l) => ({
          id: l.partId,
          name: l.part.name,
          stock: l.part.stockCount,
        })),
      },
    };
  },
});

export const createAsset = defineTool({
  name: "create_asset",
  title: "Create an asset",
  description:
    "Adds a device, plant, fixture, vehicle or other thing. Only name is required; kind defaults to device. Set a vehicle's plate and registration data with set_vehicle_details and record its odometer with record_odometer. A roof box, child seat or other accessory of a vehicle is an ordinary asset that names its vehicle (vehicle = id, name or plate); a vehicle itself belongs to nothing. Dates are YYYY-MM-DD. Add tasks for it with create_task (asset = its name or id).",
  mode: "create",
  input: {
    name: z.string().trim(),
    kind: fields.kind.optional(),
    room: fields.room.optional(),
    vehicle: fields.vehicle.optional(),
    category: fields.category.optional(),
    manufacturer: fields.manufacturer.optional(),
    model: fields.model.optional(),
    serialNumber: fields.serialNumber.optional(),
    barcode: fields.barcode.optional(),
    purchaseDate: fields.purchaseDate.optional(),
    installedDate: fields.installedDate.optional(),
    warrantyUntil: fields.warrantyUntil.optional(),
    warrantyExtendedUntil: fields.warrantyExtendedUntil.optional(),
    notes: fields.notes.optional(),
    species: fields.species.optional(),
    light: fields.light.optional(),
    waterNotes: fields.waterNotes.optional(),
    showOnEmergency: fields.showOnEmergency.optional(),
  },
  async handler({ room: roomRef, vehicle: vehicleText, ...rest }, ctx) {
    const room = roomRef ? await ctx.resolveRoom(roomRef) : undefined;
    const vehicle = vehicleText
      ? await resolveVehicle(ctx, vehicleText)
      : undefined;
    const asset = await ctx.api.call(endpoints.assetsCreate, {
      body: { ...rest, roomId: room?.id, parentAssetId: vehicle?.id },
    });
    return {
      summary: `Created ${asset.kind} "${asset.name}"${asset.roomName ? ` in ${asset.roomName}` : ""}${asset.parentAssetName ? ` for ${asset.parentAssetName}` : ""}.`,
      data: detail(asset),
    };
  },
});

export const updateAsset = defineTool({
  name: "update_asset",
  title: "Update an asset",
  description:
    "Changes fields of an asset; only the fields you pass change, and null clears one. vehicle (id, name or plate) says which vehicle an accessory belongs to, null unlinks it; a vehicle itself cannot belong to one. archived: true archives the asset (hides it, keeps its history), false restores it.",
  mode: "update",
  input: {
    asset: assetRef,
    name: z.string().trim().optional(),
    kind: fields.kind.optional(),
    ...clearable(
      "room",
      "vehicle",
      "category",
      "manufacturer",
      "model",
      "serialNumber",
      "barcode",
      "purchaseDate",
      "installedDate",
      "warrantyUntil",
      "warrantyExtendedUntil",
      "notes",
      "species",
      "light",
      "waterNotes",
    ),
    showOnEmergency: fields.showOnEmergency.optional(),
    archived: z.boolean().optional(),
  },
  async handler(
    { asset: ref, room: roomRef, vehicle: vehicleText, ...rest },
    ctx,
  ) {
    const current = await ctx.resolveAsset(ref);
    const room = roomRef ? await ctx.resolveRoom(roomRef) : undefined;
    const vehicle = vehicleText
      ? await resolveVehicle(ctx, vehicleText)
      : undefined;
    const body = {
      ...rest,
      roomId: roomRef === null ? null : room?.id,
      parentAssetId: vehicleText === null ? null : vehicle?.id,
    };
    const changed = Object.entries(body).filter(([, v]) => v !== undefined);
    if (changed.length === 0) {
      throw new ToolError(
        "invalid_request",
        "Pass at least one field to change.",
      );
    }
    const asset = await ctx.api.call(endpoints.assetsUpdate, {
      params: { id: current.id },
      body,
    });
    return {
      summary: `Updated "${asset.name}" (${changed.map(([k]) => k).join(", ")}).`,
      data: detail(asset),
    };
  },
});

export const assetTools = [
  listRooms,
  saveRoom,
  listAssets,
  getAsset,
  createAsset,
  updateAsset,
];
