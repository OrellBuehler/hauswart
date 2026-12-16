import { z } from "zod";
import { COST_CATEGORIES, COST_DEDUCTIBLE } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { CostEntry } from "../../../src/lib/api/schemas/costs";
import { changes, idOf } from "../changes";
import { ToolError } from "../errors";
import { moreHint, plural } from "../format";
import { byName, int, oneOf } from "../input";
import { defineTool } from "../tool";
import { money, toMinor } from "./amounts";
import {
  amountsByPerson,
  conversionOf,
  convertedText,
  counts,
  named,
  narrowedTo,
  NO_RATE,
  outsideNames,
  paidByOf,
  partyRow,
  transferRow,
} from "./cost-split";

export { money, rate, toMinor } from "./amounts";

import { date } from "../input";
const category = z.enum(COST_CATEGORIES);

/** The receipt task a booking is for; the booking tools of the receipt queue share it. */
export const receiptTaskId = z
  .string()
  .optional()
  .describe(
    "The receipt task (list_ai_tasks) you are booking this for: pass it for everything you book from a task, so the entry is flagged for review and recorded on it (bookedSoFar) and nothing is booked twice. A closed task is refused.",
  );

type Who = {
  name: string | null;
  userId: string | null;
  participantId: string | null;
  outside: boolean;
  amountMinor: number;
};

const who = (p: Who) => p.name ?? p.userId ?? p.participantId;

/** The people who paid an entry; the entries of older servers know one payer. */
const payersOf = (c: CostEntry): Who[] => c.payers ?? [];

/** The people who bear an entry, outside people included; the entries of older servers know members only. */
const bearersOf = (c: CostEntry): Who[] =>
  c.bearers ??
  c.shares.map((s) => ({
    name: s.userName,
    userId: s.userId,
    participantId: null,
    outside: false,
    amountMinor: s.amountMinor,
  }));

const costRow = (c: CostEntry, home: string) => {
  const payers = payersOf(c);
  const bearers = bearersOf(c);
  return {
    id: c.id,
    book: c.bookName,
    bookTaxRelevant: c.bookTaxRelevant ? true : null,
    date: c.date,
    title: c.title,
    amount: money(c.amountMinor, c.currency),
    exchangeRate: c.exchangeRate,
    converted:
      c.convertedAmountMinor == null
        ? null
        : money(c.convertedAmountMinor, c.convertedCurrency ?? home),
    noRate: counts(home, c) ? null : true,
    category: c.category,
    payee: c.payee,
    // The payer of an entry that is not shared has no name in `payers` (the member of `paidByName` paid it all).
    paidBy: payers.length > 1 ? null : (payers[0]?.name ?? c.paidByName),
    payers:
      payers.length > 1
        ? payers.map((p) => `${who(p)}: ${money(p.amountMinor, c.currency)}`)
        : null,
    split: c.splitMode,
    shares: bearers.length
      ? bearers.map((s) => `${who(s)}: ${money(s.amountMinor, c.currency)}`)
      : null,
    outside: outsideNames([...payers, ...bearers]),
    asset: c.assetName,
    room: c.roomName,
    defect:
      c.defectNumber === null ? null : `#${c.defectNumber} ${c.defectTitle}`,
    tags: c.tags.length ? c.tags.map((t) => t.name) : null,
    source: c.source === "manual" ? null : c.source,
    countsAsExpense: c.countsAsExpense ? null : false,
    deductible: c.deductible === "unknown" ? null : c.deductible,
    needsReview: c.reviewNeeded ? true : null,
    receiptTask: c.receiptTaskId,
    notes: c.notes,
  };
};

export const listCosts = defineTool({
  name: "list_costs",
  title: "List costs",
  description:
    "Cost entries of the household's books (the apartment, groceries and everyday spending, the car ...), newest first. Amounts are decimals in the entry's currency: positive = expense, negative = refund. Filters: book (a name or id, see list_cost_books), year or from/to, category, asset and room (id or name), paidBy (me, a name or id; in a group book one of its people), tag (a tag name or id, see list_cost_tags), q (text in title, payee, notes), reviewNeeded (true: only the entries a person still has to review, such as those booked from a receipt; they carry needsReview). Source recurring: booked by a recurring cost (list_cost_recurrences); finance_transaction or finance_bill: from a finance app; else entered by hand. Rows carry payers (when several paid), converted and exchangeRate, outside (people outside the household) and noRate (another currency without a rate: in no balance or total). Totals and who owes whom are in cost_summary and get_balances.",
  mode: "read",
  input: {
    book: z.string().optional(),
    year: z.number().int().min(1990).max(2200).optional(),
    from: date.optional(),
    to: date.optional(),
    category: category.optional(),
    asset: z.string().optional(),
    room: z.string().optional(),
    paidBy: z.string().optional(),
    tag: z.string().optional(),
    q: z.string().trim().optional(),
    reviewNeeded: z.boolean().optional(),
    limit: int.default(30),
    cursor: z.string().optional(),
  },
  async handler(
    { book, asset, room, paidBy, tag, reviewNeeded, ...rest },
    ctx,
  ) {
    const b = book ? await ctx.resolveBook(book) : undefined;
    const [a, r, p, t] = await Promise.all([
      asset ? ctx.resolveAsset(asset) : undefined,
      room ? ctx.resolveRoom(room) : undefined,
      paidBy ? ctx.resolvePerson(paidBy, b) : undefined,
      tag ? ctx.resolveTag(tag) : undefined,
    ]);
    const page = await ctx.api.call(endpoints.costsList, {
      query: {
        ...rest,
        bookId: b?.id,
        assetId: a?.id,
        roomId: r?.id,
        tagId: t?.id,
        paidBy: p?.id,
        reviewNeeded:
          reviewNeeded === undefined
            ? undefined
            : reviewNeeded
              ? "true"
              : "false",
      },
    });
    const home = ctx.household.currency;
    const uncounted = page.items.filter((c) => !counts(home, c)).length;
    return {
      summary: `${plural(page.items.length, "cost entry", "cost entries")}.${uncounted ? ` ${uncounted} in another currency without an exchange rate count in no balance or total (update_cost sets one).` : ""}${moreHint(page.nextCursor)}`,
      data: {
        costs: page.items.map((c) => costRow(c, home)),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const costSummary = defineTool({
  name: "cost_summary",
  title: "Costs of a year",
  description:
    "What a year cost: expense total (mortgage repayments are equity and counted separately), per category, per month, the assets with the highest costs, the tax classes (maintenance = deductible, investment = not; only books that are tax relevant have them), and the settlement of the year between the people (who paid what, who owes whom, among the book's people for a group book; recorded payments are not part of it, get_balances has the running balance with them). Default year: the current one. With asset (id, name or a vehicle's plate), book (name or id) or tag (name or id, see list_cost_tags) everything is that asset's, book's or tag's alone.",
  mode: "read",
  input: {
    year: z.number().int().min(1990).max(2200).optional(),
    asset: z.string().optional(),
    book: z.string().optional(),
    tag: z.string().optional(),
  },
  async handler({ year, asset, book, tag }, ctx) {
    const [a, b, t] = await Promise.all([
      asset ? ctx.resolveAsset(asset) : undefined,
      book ? ctx.resolveBook(book) : undefined,
      tag ? ctx.resolveTag(tag) : undefined,
    ]);
    const s = await ctx.api.call(endpoints.costsSummary, {
      query: { year, assetId: a?.id, bookId: b?.id, tagId: t?.id },
    });
    const m = (n: number) => money(n, s.currency);
    const scope = [b?.name, a?.name, t?.name].filter(Boolean).join(", ");
    const group = s.group && s.parties && s.suggestedTransfers;
    const settlement = (
      group ? (s.suggestedTransfers ?? []) : s.settlement
    ).map((x) => transferRow(x, m));
    return {
      summary: `${s.year}${scope ? ` (${scope})` : ""}: ${m(s.expenseTotalMinor)} in expenses${
        settlement.length
          ? `; ${settlement.map((t) => `${t.from} owes ${t.to} ${t.amount}`).join(", ")}`
          : "; nothing to settle"
      }.`,
      data: {
        year: s.year,
        currency: s.currency,
        expenseTotal: m(s.expenseTotalMinor),
        equityTotal: m(s.equityTotalMinor),
        byCategory: s.byCategory.map((c) => ({
          category: c.category,
          total: m(c.totalMinor),
          count: c.count,
        })),
        byMonth: s.byMonth.map((x) => ({
          month: x.month,
          total: m(x.totalMinor),
        })),
        topAssets: s.byAsset.map((x) => ({
          asset: x.assetName,
          total: m(x.totalMinor),
          count: x.count,
        })),
        byDeductible: s.byDeductible.map((x) => ({
          deductible: x.deductible,
          total: m(x.totalMinor),
        })),
        people: group
          ? s.parties?.map((x) => partyRow(x, m))
          : s.people.map((x) => ({
              person: x.userName ?? x.userId,
              paid: m(x.paidMinor),
              share: m(x.shareMinor),
              balance: m(x.balanceMinor),
            })),
        settlement,
        otherCurrencyEntries: s.otherCurrencyCount || null,
        splitEntriesWithoutPayer: s.unassignedPayerCount || null,
      },
    };
  },
});

const invalid = (message: string) => new ToolError("invalid_request", message);

/** `byParts` counts the parts of `shares`; next to payers alone it would change nothing, so it is refused, not ignored. */
const refuseByPartsWithoutShares = (shares: unknown) => {
  if (shares) return;
  throw invalid(
    "byParts says that shares are parts ({Anna: 2, Ben: 1}): give shares with it. payers are amounts, never parts.",
  );
};

/** `Booked`/`Saved`, the amount and what it came to in the household currency, and a warning when it counts in nothing. */
const savedLine = (verb: string, c: CostEntry, home: string, tail = "") =>
  `${verb} ${money(c.amountMinor, c.currency)}${convertedText(c, home)} "${c.title}" (${c.category}) in ${c.bookName}${tail}.${counts(home, c) ? "" : ` ${NO_RATE}`}`;

export const createCost = defineTool({
  name: "create_cost",
  title: "Book a cost",
  description:
    "Books an expense (negative amount: a refund). amount is a decimal such as '123.45' in the household currency unless currency is given; for another currency add exchangeRate (household units per 1 unit, '0.9432') or convertedAmount (what the bank charged, in the household currency), else it counts in no balance or total (whoami shows the last rates). category is required. book is a cost book by name or id (list_cost_books; the default book when omitted). People are names, ids or 'me'; in a group book its people, outside ones too. paidBy defaults to the token's user; payers {person: amount} for several. split is 'ownership', 'equal' or 'none'; omitted, the book's default applies. participants split equally among those only (implies 'equal'); shares {person: amount} by exact amounts, or with byParts: true by parts ({Anna: 2, Ben: 1}). payers and shares add up to amount, positive also for a refund. date defaults to today. asset, room by name. deductible: maintenance (tax deductible) or investment, only in tax relevant books; countsAsExpense is false for mortgage repayments by default. tags: names or ids (list_cost_tags); an unknown tag is an error, nothing is booked. Check list_costs first to avoid booking twice. For a receipt task pass receiptTaskId.",
  mode: "create",
  scopes: ["costs:write"],
  input: {
    title: z.string().trim(),
    amount: z
      .string()
      .trim()
      .describe("Decimal amount, e.g. '123.45'; negative for a refund"),
    category: oneOf(COST_CATEGORIES).describe(
      "One of the categories of list_costs",
    ),
    date: date.optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    exchangeRate: z.string().optional(),
    convertedAmount: z.string().optional(),
    asset: z.string().optional(),
    room: z.string().optional(),
    payee: z.string().optional(),
    notes: z.string().optional().describe("Markdown"),
    paidBy: z.string().optional(),
    payers: byName.optional(),
    book: z.string().optional(),
    split: z.enum(["ownership", "equal", "none"]).optional(),
    participants: z.array(z.string()).min(1).max(20).optional(),
    shares: byName.optional(),
    byParts: z.boolean().optional(),
    tags: z.array(z.string()).max(10).optional(),
    deductible: z.enum(COST_DEDUCTIBLE).optional(),
    countsAsExpense: z.boolean().optional(),
    receiptTaskId,
  },
  async handler(args, ctx) {
    const {
      amount,
      asset,
      room,
      paidBy,
      book,
      split,
      participants,
      tags,
      currency,
      payers,
      shares,
      byParts,
      exchangeRate,
      convertedAmount,
      ...rest
    } = args;
    const home = ctx.household.currency;
    const unit = currency ?? home;
    const amountMinor = toMinor(amount, unit);
    if (paidBy && payers) throw invalid("Give paidBy or payers, not both.");
    if (shares && (participants || split)) {
      throw invalid(
        "shares make the split custom: leave out split and participants.",
      );
    }
    if (byParts) refuseByPartsWithoutShares(shares);
    const conversion = conversionOf(ctx, exchangeRate, convertedAmount);
    if (unit === home && (exchangeRate ?? convertedAmount) !== undefined) {
      throw invalid(
        `exchangeRate and convertedAmount are for an amount in another currency than ${home}: pass currency.`,
      );
    }
    const byName = Boolean(paidBy || participants || payers || shares);
    const [a, r, b, labels] = await Promise.all([
      asset ? ctx.resolveAsset(asset) : undefined,
      room ? ctx.resolveRoom(room) : undefined,
      book ? ctx.resolveBook(book) : byName ? ctx.defaultBook() : undefined,
      tags ? Promise.all(tags.map((x) => ctx.resolveTag(x))) : undefined,
    ]);
    const whole = Math.abs(amountMinor);
    const [paid, who, payerList, shareList] = await Promise.all([
      paidBy ? ctx.resolvePerson(paidBy, b) : undefined,
      participants
        ? Promise.all(participants.map((x) => ctx.resolvePerson(x, b)))
        : undefined,
      payers
        ? amountsByPerson(ctx, b, "payers", payers, whole, unit)
        : undefined,
      shares
        ? amountsByPerson(ctx, b, "shares", shares, whole, unit, byParts)
        : undefined,
    ]);
    const cost = await ctx.api.call(endpoints.costsCreate, {
      body: {
        ...rest,
        amountMinor,
        currency,
        exchangeRate: conversion.exchangeRate ?? undefined,
        convertedAmountMinor: conversion.convertedAmountMinor ?? undefined,
        assetId: a?.id,
        roomId: r?.id,
        ...(payerList
          ? { payers: payerList }
          : paid
            ? paidByOf(paid)
            : { paidByUserId: ctx.me.id }),
        bookId: b?.id,
        splitMode: shareList
          ? "custom"
          : (split ?? (who ? "equal" : undefined)),
        shareAmounts: shareList,
        ...narrowedTo(who),
        tagIds: labels?.map((t) => t.id),
        idempotencyKey: ctx.newKey(),
      },
    });
    const paidText =
      (cost.payers ?? []).length > 1
        ? (cost.payers ?? [])
            .map((p) => `${p.name} ${money(p.amountMinor, cost.currency)}`)
            .join(" + ")
        : (cost.payers?.[0]?.name ?? cost.paidByName ?? "nobody");
    return {
      summary: savedLine("Booked", cost, home, `, paid by ${paidText}`),
      data: costRow(cost, home),
    };
  },
});

export const updateCost = defineTool({
  name: "update_cost",
  title: "Change a cost entry",
  description:
    "Changes a cost entry (id from list_costs); only the fields passed change, null clears asset, room, payee, notes or exchangeRate (the conversion). Fields as in create_cost, people being those of the entry's book (or of book when it moves); payers or paidBy replace who paid, shares, participants or split replace the split. book moves the entry to another open book, tags replace its tags, reviewed: true marks it as reviewed (clears needsReview). The amount, currency and date of an entry a fuel fill booked change with update_fuel_log.",
  mode: "update",
  scopes: ["costs:write"],
  input: {
    id: z.string(),
    title: z.string().optional(),
    amount: z.string().optional(),
    currency: z.string().optional(),
    exchangeRate: z.string().nullable().optional(),
    convertedAmount: z.string().optional(),
    category: oneOf(COST_CATEGORIES).optional(),
    date: date.optional(),
    asset: z.string().nullable().optional(),
    room: z.string().nullable().optional(),
    payee: z.string().nullable().optional(),
    notes: z.string().nullable().optional().describe("Markdown"),
    paidBy: z.string().optional(),
    payers: byName.optional(),
    book: z.string().optional(),
    split: z.enum(["ownership", "equal", "none"]).optional(),
    participants: z.array(z.string()).min(1).max(20).optional(),
    shares: byName.optional(),
    byParts: z.boolean().optional(),
    tags: z.array(z.string()).optional(),
    deductible: z.enum(COST_DEDUCTIBLE).optional(),
    countsAsExpense: z.boolean().optional(),
    reviewed: z.literal(true).optional(),
  },
  async handler(args, ctx) {
    const { id, amount, currency, reviewed } = args;
    const home = ctx.household.currency;
    if (args.paidBy && args.payers) {
      throw invalid("Give paidBy or payers, not both.");
    }
    if (args.shares && (args.participants || args.split)) {
      throw invalid(
        "shares make the split custom: leave out split and participants.",
      );
    }
    if (args.byParts) refuseByPartsWithoutShares(args.shares);
    const conversion = conversionOf(
      ctx,
      args.exchangeRate,
      args.convertedAmount,
    );
    let entry: Promise<CostEntry> | undefined;
    const current = () =>
      (entry ??= ctx.api.call(endpoints.costsGet, { params: { id } }));
    const unit = async () => currency ?? (await current()).currency;
    const amountMinor =
      amount === undefined ? undefined : toMinor(amount, await unit());
    const whole = async () =>
      Math.abs(amountMinor ?? (await current()).amountMinor);
    const byName = Boolean(
      args.paidBy || args.participants || args.payers || args.shares,
    );
    const [assetId, roomId, target, labels] = await Promise.all([
      idOf(args.asset, ctx.resolveAsset),
      idOf(args.room, ctx.resolveRoom),
      args.book
        ? ctx.resolveBook(args.book)
        : byName
          ? current().then((c) =>
              ctx.api.call(endpoints.costBooksGet, {
                params: { id: c.bookId },
              }),
            )
          : undefined,
      args.tags
        ? Promise.all(args.tags.map((x) => ctx.resolveTag(x)))
        : undefined,
    ]);
    const [paid, who, payerList, shareList] = await Promise.all([
      args.paidBy ? ctx.resolvePerson(args.paidBy, target) : undefined,
      args.participants
        ? Promise.all(
            args.participants.map((x) => ctx.resolvePerson(x, target)),
          )
        : undefined,
      args.payers
        ? amountsByPerson(
            ctx,
            target,
            "payers",
            args.payers,
            await whole(),
            await unit(),
          )
        : undefined,
      args.shares
        ? amountsByPerson(
            ctx,
            target,
            "shares",
            args.shares,
            await whole(),
            await unit(),
            args.byParts,
          )
        : undefined,
    ]);
    const body = {
      title: args.title,
      amountMinor,
      currency,
      ...conversion,
      category: args.category,
      date: args.date,
      assetId,
      roomId,
      payee: args.payee,
      notes: args.notes,
      // One person who paid it all replaces the payers: a bare paidBy that equals the main payer would change nothing.
      payers:
        payerList ??
        (paid ? [{ ...named(paid), amountMinor: await whole() }] : undefined),
      bookId: args.book ? target?.id : undefined,
      splitMode: shareList
        ? ("custom" as const)
        : (args.split ?? (who ? ("equal" as const) : undefined)),
      shareAmounts: shareList,
      ...narrowedTo(who),
      tagIds: labels?.map((t) => t.id),
      deductible: args.deductible,
      countsAsExpense: args.countsAsExpense,
    };
    if (!reviewed) changes(body);
    let cost = Object.values(body).some((v) => v !== undefined)
      ? await ctx.api.call(endpoints.costsUpdate, { params: { id }, body })
      : undefined;
    if (reviewed) {
      cost = await ctx.api.call(endpoints.costsReview, { params: { id } });
    }
    if (!cost) throw new ToolError("internal", "Nothing was changed.");
    return {
      summary: savedLine("Saved", cost, home),
      data: costRow(cost, home),
    };
  },
});

export const costTools = [listCosts, costSummary, createCost, updateCost];
