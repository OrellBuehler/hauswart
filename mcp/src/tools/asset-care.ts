import { z } from "zod";
import {
  HINT_KINDS,
  SERVICE_LOG_KINDS,
  WARRANTY_STATUSES,
} from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { Hint } from "../../../src/lib/api/schemas/hints";
import type { Warranty } from "../../../src/lib/api/schemas/warranties";
import type { ServiceLogEntry } from "../../../src/lib/api/schemas/service-log";
import { changes, idOf, need } from "../changes";
import { moreHint, plural } from "../format";
import { defineTool } from "../tool";
import { resolveContact, resolveTask } from "./resolve";

import { clearable, date, int, paging, text } from "../input";

const hintRow = (h: Hint) => ({
  id: h.id,
  asset: h.assetName,
  assetId: h.assetId,
  kind: h.kind,
  title: h.title,
  text: h.bodyMd,
  pinned: h.pinned ? true : null,
  task: h.taskTitle,
  comments: h.commentCount || null,
});

const warrantyRow = (w: Warranty) => ({
  assetId: w.assetId,
  asset: w.assetName,
  room: w.roomName,
  manufacturer: w.manufacturer,
  model: w.model,
  purchaseDate: w.purchaseDate,
  warrantyUntil: w.warrantyUntil,
  extendedUntil: w.warrantyExtendedUntil,
  effectiveUntil: w.effectiveUntil,
  status: w.status,
  daysLeft: w.daysLeft,
});

const logRow = (e: ServiceLogEntry) => ({
  id: e.id,
  asset: e.assetName,
  assetId: e.assetId,
  date: e.date,
  kind: e.kind,
  title: e.title,
  description: e.descriptionMd || null,
  contact: e.contactName,
  performedBy: e.performedBy,
  costMinor: e.costMinor,
  currency: e.currency,
  odometer: e.odometer,
});

export const listHints = defineTool({
  name: "list_hints",
  title: "List care hints",
  description:
    "Care hints attached to assets: tips, rules and warnings such as 'run the dishwasher hot once a month' or 'never use bleach on the worktop'. Filter by asset (id or name) and kind (tip, rule, warning). Pinned hints come first. Read these before advising on how to use or care for a device.",
  mode: "read",
  input: {
    asset: z.string().optional(),
    kind: z.enum(HINT_KINDS).optional(),
    limit: int.default(50),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    const asset = args.asset ? await ctx.resolveAsset(args.asset) : undefined;
    const page = await ctx.api.call(endpoints.hintsList, {
      query: {
        assetId: asset?.id,
        kind: args.kind,
        cursor: args.cursor,
        limit: args.limit,
      },
    });
    return {
      summary: `${plural(page.items.length, "hint")}${asset ? ` for ${asset.name}` : ""}.${moreHint(page.nextCursor)}`,
      data: { hints: page.items.map(hintRow), nextCursor: page.nextCursor },
    };
  },
});

export const addServiceLog = defineTool({
  name: "add_service_log",
  title: "Log service work on an asset",
  description:
    "Adds an entry to an asset's service log: maintenance, repair, installation, inspection, replacement or other. title is required; date defaults to today. contact (id or name from list_contacts) is who did it, performedBy a free-text name, costMinor the cost in minor units of the household currency (cents/Rappen; 12900 = 129.00). resolvedNoteIds are notes of this asset (ids from list_asset_notes) that the work addressed: they become resolved. For work done as part of a recurring task prefer complete_task, which can log it too.",
  mode: "create",
  input: {
    asset: z.string().describe("Asset id, name or (vehicles) plate"),
    title: z.string().trim(),
    kind: z.enum(SERVICE_LOG_KINDS).default("maintenance"),
    date: date.optional(),
    descriptionMd: z.string().optional().describe("Markdown"),
    contact: z.string().optional(),
    performedBy: z.string().trim().optional(),
    costMinor: z.number().int().min(0).optional(),
    resolvedNoteIds: z
      .array(z.string())
      .max(50)
      .optional()
      .describe("Ids of the asset's open notes this work addressed"),
  },
  async handler({ asset: assetRef, contact: contactRef, ...rest }, ctx) {
    const [asset, contact] = await Promise.all([
      ctx.resolveAsset(assetRef),
      contactRef ? resolveContact(ctx, contactRef) : undefined,
    ]);
    const entry = await ctx.api.call(endpoints.assetServiceLogCreate, {
      params: { id: asset.id },
      body: { ...rest, contactId: contact?.id },
    });
    return {
      summary: `Logged ${entry.kind} "${entry.title}" on ${entry.assetName} (${entry.date}).`,
      data: logRow(entry),
    };
  },
});

export const listWarranties = defineTool({
  name: "list_warranties",
  title: "List warranties",
  description:
    "Warranty status of the household's assets, soonest to expire first: valid, expiring (within 90 days) or expired, with the last day of cover and the days left. The later of warranty and extended warranty counts. Filter by status. Use it before paying for a repair of something that may still be covered.",
  mode: "read",
  input: {
    status: z.enum(WARRANTY_STATUSES).optional(),
    limit: int.default(50),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    const page = await ctx.api.call(endpoints.warrantiesList, { query: args });
    return {
      summary: `${plural(page.items.length, "warranty", "warranties")}.${moreHint(page.nextCursor)}`,
      data: {
        warranties: page.items.map(warrantyRow),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const listServiceLog = defineTool({
  name: "list_service_log",
  title: "List service log entries",
  description:
    "What was done to the household's assets (add_service_log, completed tasks that logged work), newest first. Filter by asset (id or name), kind and from/to.",
  mode: "read",
  input: {
    asset: text,
    kind: z.enum(SERVICE_LOG_KINDS).optional(),
    from: date.optional(),
    to: date.optional(),
    ...paging,
  },
  async handler({ asset, ...query }, ctx) {
    const assetId = (await idOf(asset, ctx.resolveAsset)) ?? undefined;
    const page = await ctx.api.call(endpoints.serviceLogList, {
      query: { ...query, assetId },
    });
    return {
      summary: `${plural(page.items.length, "service log entry", "service log entries")}.${moreHint(page.nextCursor)}`,
      data: { entries: page.items.map(logRow), nextCursor: page.nextCursor },
    };
  },
});

export const updateServiceLog = defineTool({
  name: "update_service_log",
  title: "Correct a service log entry",
  description:
    "Corrects a service log entry (id and assetId from list_service_log); only the fields passed change, as in add_service_log; null clears contact, performedBy, costMinor or odometer. odometer (vehicles) is what the display showed.",
  mode: "update",
  input: {
    assetId: z.string(),
    id: z.string(),
    title: text,
    kind: z.enum(SERVICE_LOG_KINDS).optional(),
    date: date.optional(),
    descriptionMd: text.describe("Markdown"),
    contact: clearable,
    performedBy: clearable,
    costMinor: int.nullable().optional(),
    odometer: z.number().nullable().optional(),
    resolvedNoteIds: z.array(z.string()).optional(),
  },
  async handler({ assetId, id: entryId, contact, ...rest }, ctx) {
    const contactId = await idOf(contact, (c) => resolveContact(ctx, c));
    const entry = await ctx.api.call(endpoints.assetServiceLogUpdate, {
      params: { id: assetId, entryId },
      body: changes({ ...rest, contactId }),
    });
    return {
      summary: `Saved ${entry.kind} "${entry.title}" on ${entry.assetName} (${entry.date}).`,
      data: logRow(entry),
    };
  },
});

export const saveHint = defineTool({
  name: "save_hint",
  title: "Add or change a care hint",
  description:
    "Without id adds a care hint to an asset (asset and title required); with id (from list_hints) changes only the fields passed. kind is tip (default), rule or warning; text is markdown; pinned puts it first; task (id or title, null unlinks) is the recurring task that goes with it.",
  mode: "create",
  input: {
    id: text,
    asset: text,
    title: text,
    text,
    kind: z.enum(HINT_KINDS).optional(),
    pinned: z.boolean().optional(),
    task: clearable,
  },
  async handler({ id, asset, text: bodyMd, task, ...rest }, ctx) {
    const fields = {
      ...rest,
      bodyMd,
      taskId: await idOf(task, (t) => resolveTask(ctx, t)),
    };
    const what = "a hint";
    const saved = id
      ? await ctx.api.call(endpoints.hintsUpdate, {
          params: { id },
          body: changes(fields),
        })
      : await ctx.api.call(endpoints.assetHintsCreate, {
          params: {
            id: (await ctx.resolveAsset(need(asset, "asset", what))).id,
          },
          body: { ...fields, title: need(rest.title, "title", what) },
        });
    return {
      summary: `${id ? "Saved" : "Added"} the ${saved.kind} "${saved.title}" on ${saved.assetName}.`,
      data: hintRow(saved),
    };
  },
});

export const assetCareTools = [
  listHints,
  saveHint,
  addServiceLog,
  listServiceLog,
  updateServiceLog,
  listWarranties,
];
