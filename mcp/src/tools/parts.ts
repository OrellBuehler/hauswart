import { z } from "zod";
import { PART_MOVEMENT_REASONS } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { OrderNowItem, Part } from "../../../src/lib/api/schemas/parts";
import { changes, need } from "../changes";
import { ToolError } from "../errors";
import { moreHint, plural } from "../format";
import { clearable, text } from "../input";
import { defineTool } from "../tool";
import { resolvePart, resolveTask } from "./resolve";

const partRef = z
  .string()
  .describe("Part id, name or part number, from list_parts");

const partRow = (p: Part) => ({
  id: p.id,
  name: p.name,
  partNumber: p.partNumber,
  supplier: p.supplier,
  stock: p.stockCount,
  minStock: p.minStock || null,
  lowStock: p.lowStock ? true : null,
  reorderQty: p.reorderQty,
  leadTimeDays: p.leadTimeDays,
  onOrder: p.orderedQty || null,
  orderedAt: p.orderedAt?.slice(0, 10),
  notes: p.notes,
  archived: p.archivedAt ? true : null,
});

const orderRow = (i: OrderNowItem) => ({
  part: i.partName,
  partId: i.partId,
  task: i.taskTitle,
  quantity: i.quantity,
  inStock: i.stockCount,
  neededBy: i.neededBy,
  orderBy: i.orderBy,
  late: i.late ? true : null,
  supplier: i.supplier,
  shopUrl: i.shopUrl,
});

export const listParts = defineTool({
  name: "list_parts",
  title: "List spare parts",
  description:
    "Spare parts and consumables (filter cartridges, seals, bulbs) with stock, minimum stock and what is on order. Filter by q (name, part number, supplier), asset (id or name) the part belongs to, or lowStock (below minimum). orderNow: true returns instead the shopping list: parts that must be ordered now for upcoming tasks, with order-by dates and shop links. Archived parts are hidden unless includeArchived.",
  mode: "read",
  input: {
    q: z.string().trim().optional(),
    asset: z.string().optional(),
    lowStock: z.boolean().optional(),
    orderNow: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    limit: z.number().int().default(30),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    if (args.orderNow) {
      const { items } = await ctx.api.call(endpoints.partsOrderNow);
      return {
        summary: `${plural(items.length, "part")} to order now.`,
        data: { orderNow: items.map(orderRow) },
      };
    }
    const asset = args.asset ? await ctx.resolveAsset(args.asset) : undefined;
    const page = await ctx.api.call(endpoints.partsList, {
      query: {
        q: args.q,
        assetId: asset?.id,
        lowStock:
          args.lowStock === undefined
            ? undefined
            : args.lowStock
              ? "true"
              : "false",
        includeArchived: args.includeArchived ? "true" : undefined,
        cursor: args.cursor,
        limit: args.limit,
      },
    });
    return {
      summary: `${plural(page.items.length, "part")}.${moreHint(page.nextCursor)}`,
      data: { parts: page.items.map(partRow), nextCursor: page.nextCursor },
    };
  },
});

export const adjustStock = defineTool({
  name: "adjust_stock",
  title: "Adjust the stock of a part",
  description:
    "Books a stock movement for a spare part and returns the new stock. delta is the change: negative when parts were used up, positive when bought (a purchase also ends a pending order). reason defaults to `used` for a negative and `bought` for a positive delta; use `correction` after counting. Stock never goes below zero. Completing a task that has the part linked already books its usage, do not book it twice.",
  mode: "create",
  input: {
    part: partRef,
    delta: z
      .number()
      .int()
      .min(-100_000)
      .max(100_000)
      .describe("Change in pieces: -2 = two used, +10 = ten bought"),
    reason: z.enum(PART_MOVEMENT_REASONS).optional(),
    note: z.string().trim().optional(),
  },
  async handler({ part: ref, delta, reason, note }, ctx) {
    if (delta === 0) {
      throw new ToolError("invalid_request", "delta must not be zero.");
    }
    const part = await resolvePart(ctx, ref);
    const updated = await ctx.api.call(endpoints.partsStock, {
      params: { id: part.id },
      body: { delta, reason: reason ?? (delta < 0 ? "used" : "bought"), note },
    });
    return {
      summary: `${updated.name}: stock ${part.stockCount} -> ${updated.stockCount}${updated.lowStock ? " (below minimum)" : ""}.`,
      data: partRow(updated),
    };
  },
});

const count = z.number().int().optional();

export const savePart = defineTool({
  name: "save_part",
  title: "Create or change a spare part",
  description:
    "Without part creates a spare part (name required; stock is the starting stock); with part (id, name or part number) changes only the fields passed, null clears one. unitPriceMinor is in minor units. orderedQty marks that many as ordered (0 clears the order; booking the purchase with adjust_stock clears it too). archived hides the part. Stock itself changes with adjust_stock.",
  mode: "create",
  input: {
    part: text,
    name: text,
    partNumber: clearable,
    supplier: clearable,
    shopUrl: text,
    unitPriceMinor: z.number().int().nullable().optional(),
    stock: count,
    minStock: count,
    reorderQty: count,
    leadTimeDays: count,
    notes: clearable,
    orderedQty: count,
    archived: z.boolean().optional(),
  },
  async handler({ part: ref, stock, orderedQty, archived, ...fields }, ctx) {
    let saved: Part;
    if (ref) {
      if (stock !== undefined) {
        throw new ToolError(
          "invalid_request",
          "stock is the starting stock of a new part; change it with adjust_stock.",
        );
      }
      const part = await resolvePart(ctx, ref);
      const body = { ...fields, archived };
      if (orderedQty === undefined) changes(body);
      saved = Object.values(body).some((v) => v !== undefined)
        ? await ctx.api.call(endpoints.partsUpdate, {
            params: { id: part.id },
            body,
          })
        : part;
    } else {
      saved = await ctx.api.call(endpoints.partsCreate, {
        body: {
          ...fields,
          name: need(fields.name, "name", "a part"),
          stockCount: stock,
        },
      });
    }
    if (orderedQty !== undefined) {
      saved = await ctx.api.call(endpoints.partsOrdered, {
        params: { id: saved.id },
        body: { qty: orderedQty },
      });
    }
    return {
      summary: `${ref ? "Saved" : "Created"} the part ${saved.name}${saved.orderedQty ? `; ${saved.orderedQty} on order` : ""}.`,
      data: partRow(saved),
    };
  },
});

export const linkPart = defineTool({
  name: "link_part",
  title: "Link a spare part to an asset or task",
  description:
    "Says that a part (id, name or part number) belongs to an asset (id or name) or is used by a task (id or title): give one of asset and task. For a task, qty (default 1) is taken out of stock on every completion; calling again changes it. remove: true takes the link away. get_asset and get_task list the linked parts.",
  mode: "update",
  input: {
    part: z.string(),
    asset: text,
    task: text,
    qty: count,
    remove: z.boolean().optional(),
  },
  async handler({ part: ref, asset, task, qty, remove }, ctx) {
    if ((asset === undefined) === (task === undefined)) {
      throw new ToolError("invalid_request", "Give one of asset and task.");
    }
    const part = await resolvePart(ctx, ref);
    const partId = part.id;
    let owner: string;
    if (task !== undefined) {
      const t = await resolveTask(ctx, task);
      owner = t.title;
      const params = { id: t.id, partId };
      const { items } = await ctx.api.call(endpoints.taskPartsList, {
        params: { id: t.id },
        query: { limit: 200 },
      });
      const linked = items.find((l) => l.partId === partId);
      if (remove) {
        if (linked) await ctx.api.call(endpoints.taskPartsUnlink, { params });
      } else if (!linked) {
        await ctx.api.call(endpoints.taskPartsLink, {
          params: { id: t.id },
          body: { partId, qty },
        });
      } else if (qty !== undefined && qty !== linked.qty) {
        await ctx.api.call(endpoints.taskPartsUpdate, {
          params,
          body: { qty },
        });
      }
    } else {
      const a = await ctx.resolveAsset(asset as string);
      owner = a.name;
      const { items } = await ctx.api.call(endpoints.assetPartsList, {
        params: { id: a.id },
        query: { limit: 200 },
      });
      const linked = items.some((l) => l.partId === partId);
      if (remove && linked) {
        await ctx.api.call(endpoints.assetPartsUnlink, {
          params: { id: a.id, partId },
        });
      } else if (!remove && !linked) {
        await ctx.api.call(endpoints.assetPartsLink, {
          params: { id: a.id },
          body: { partId },
        });
      }
    }
    return {
      summary: remove
        ? `${part.name} is no longer linked to ${owner}.`
        : `${part.name} is linked to ${owner}.`,
      data: { partId },
    };
  },
});

export const partTools = [listParts, adjustStock, savePart, linkPart];
