import { z } from "zod";
import {
  COST_CATEGORIES,
  COST_RECURRENCE_FREQUENCIES,
} from "../../../src/lib/api/enums";
import type { CostRecurrence } from "../../../src/lib/api/schemas/cost-recurrences";
import { endpoints } from "../../../src/lib/api/registry";
import { changes, idOf, need } from "../changes";
import { plural } from "../format";
import { clearable, date, oneOf, text } from "../input";
import { defineTool } from "../tool";
import { money, toMinor } from "./costs";

const UNIT = {
  monthly: "month",
  quarterly: "quarter",
  yearly: "year",
} as const;

/** "every 2 months on day 31 (the last day of shorter months), from 2026-01-31". */
function describeRule(r: CostRecurrence): string {
  const unit = UNIT[r.frequency];
  const every =
    r.interval === 1 ? `every ${unit}` : `every ${r.interval} ${unit}s`;
  const day = `on day ${r.dayOfMonth}${r.dayOfMonth > 28 ? " (the last day of shorter months)" : ""}`;
  return `${every} ${day}, from ${r.startDate}${r.endDate ? ` to ${r.endDate}` : ""}`;
}

export const listCostRecurrences = defineTool({
  name: "list_cost_recurrences",
  title: "List recurring costs",
  description:
    "The costs that repeat on their own (rent, an insurance premium, a subscription), set up with save_cost_recurrence. Each is the template of an entry (amount, category, book, payer, split, tags) and a schedule; hauswart books an entry with source recurring on every date the schedule falls due, so do not book those by hand: check list_costs first. Shows the next date, the newest occurrence booked and, when a booking failed, why (book_archived: the book is closed, move the recurring cost to another one). active true lists the ones that book, false the paused and finished ones.",
  mode: "read",
  input: { active: z.boolean().optional() },
  async handler({ active }, ctx) {
    const { items } = await ctx.api.call(endpoints.costRecurrencesList, {
      query: {
        active: active === undefined ? undefined : active ? "true" : "false",
      },
    });
    return {
      summary: `${plural(items.length, "recurring cost")}.`,
      data: {
        recurrences: items.map(recurrenceRow),
      },
    };
  },
});

const recurrenceRow = (r: CostRecurrence) => ({
  id: r.id,
  title: r.title,
  amount: money(r.amountMinor, r.currency),
  category: r.category,
  book: r.bookName,
  schedule: describeRule(r),
  next: r.nextDate,
  lastBooked: r.lastOccurrenceDate,
  status: !r.active ? "paused" : r.nextDate === null ? "finished" : null,
  problem: r.lastError,
  payee: r.payee,
  paidBy: r.paidByName,
  split: r.splitMode,
  asset: r.assetName,
  room: r.roomName,
  tags: r.tags.length ? r.tags.map((t) => t.name) : null,
  countsAsExpense: r.countsAsExpense ? null : false,
});

export const saveCostRecurrence = defineTool({
  name: "save_cost_recurrence",
  title: "Set up or change a recurring cost",
  description:
    "Without id sets up a recurring cost (title, amount, category, frequency and startDate required); with id (from list_cost_recurrences) changes only the fields passed, for the entries booked from now on. The entry fields are those of create_cost. Booked every interval (default 1) months, quarters or years on dayOfMonth (default: the day of startDate) from startDate to endDate; a startDate in the past books the missed occurrences at once. active: false pauses it, true resumes from today.",
  mode: "create",
  scopes: ["costs:write"],
  input: {
    id: text,
    title: text,
    amount: text,
    currency: text,
    category: oneOf(COST_CATEGORIES).optional(),
    frequency: z.enum(COST_RECURRENCE_FREQUENCIES).optional(),
    interval: z.number().int().optional(),
    dayOfMonth: z.number().int().optional(),
    startDate: date.optional(),
    endDate: date.nullable().optional(),
    book: text,
    asset: clearable,
    room: clearable,
    payee: clearable,
    notes: clearable,
    paidBy: text,
    split: z.enum(["ownership", "equal", "none"]).optional(),
    participants: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    active: z.boolean().optional(),
  },
  async handler(args, ctx) {
    const { id, amount, currency } = args;
    const [assetId, roomId, paidByUserId, bookId, participantIds, labels] =
      await Promise.all([
        idOf(args.asset, ctx.resolveAsset),
        idOf(args.room, ctx.resolveRoom),
        args.paidBy ? ctx.resolveUser(args.paidBy) : undefined,
        idOf(args.book, ctx.resolveBook),
        args.participants
          ? Promise.all(args.participants.map((x) => ctx.resolveUser(x)))
          : undefined,
        args.tags
          ? Promise.all(args.tags.map((x) => ctx.resolveTag(x)))
          : undefined,
      ]);
    const amountMinor =
      amount === undefined
        ? undefined
        : toMinor(
            amount,
            currency ??
              (id
                ? (
                    await ctx.api.call(endpoints.costRecurrencesGet, {
                      params: { id },
                    })
                  ).currency
                : ctx.household.currency),
          );
    const fields = {
      title: args.title,
      amountMinor,
      currency,
      category: args.category,
      frequency: args.frequency,
      interval: args.interval,
      dayOfMonth: args.dayOfMonth,
      startDate: args.startDate,
      endDate: args.endDate,
      bookId: bookId ?? undefined,
      assetId,
      roomId,
      payee: args.payee,
      notes: args.notes,
      paidByUserId,
      splitMode:
        args.split ?? (participantIds ? ("equal" as const) : undefined),
      participantIds,
      tagIds: labels?.map((t) => t.id),
      active: args.active,
    };
    const what = "a recurring cost";
    const saved = id
      ? await ctx.api.call(endpoints.costRecurrencesUpdate, {
          params: { id },
          body: changes(fields),
        })
      : await ctx.api.call(endpoints.costRecurrencesCreate, {
          body: {
            ...fields,
            title: need(fields.title, "title", what),
            amountMinor: need(amountMinor, "amount", what),
            category: need(fields.category, "category", what),
            frequency: need(fields.frequency, "frequency", what),
            startDate: need(fields.startDate, "startDate", what),
          },
        });
    return {
      summary: `${id ? "Saved" : "Set up"} "${saved.title}": ${money(saved.amountMinor, saved.currency)} ${describeRule(saved)}; next ${saved.nextDate ?? "none"}.`,
      data: recurrenceRow(saved),
    };
  },
});

export const costRecurrenceTools = [listCostRecurrences, saveCostRecurrence];
