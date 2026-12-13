import { z } from "zod";
import { endpoints } from "../../../src/lib/api/registry";
import type { CostBalances } from "../../../src/lib/api/schemas/costs";
import type {
  CostBook,
  CostBookParticipantInput,
} from "../../../src/lib/api/schemas/cost-books";
import type { Settlement } from "../../../src/lib/api/schemas/settlements";
import { ApiError } from "../../../src/lib/api/errors";
import { changes, need } from "../changes";
import { ambiguous, type ToolContext } from "../context";
import { describeError, ToolError } from "../errors";
import { moreHint, plural } from "../format";
import { sameName } from "../names";
import { defineTool } from "../tool";
import { date, int, paging } from "../input";
import { money, toMinor } from "./costs";
import {
  conversionOf,
  convertedText,
  counts,
  outsideNames,
  partyRow,
  personLabel,
  transferRow,
} from "./cost-split";

const bookRow = (b: CostBook) => {
  const people = b.group ? (b.participants ?? []) : [];
  const closed = people.filter((p) => p.archived).map((p) => p.name);
  return {
    id: b.id,
    name: b.name,
    defaultSplit: b.defaultSplitMode,
    taxRelevant: b.taxRelevant ? true : null,
    isDefault: b.isDefault ? true : null,
    archived: b.archivedAt !== null ? true : null,
    group: people.length ? true : null,
    people: people.length ? people.map((p) => p.name) : null,
    outside: outsideNames(people),
    archivedPeople: closed.length ? closed : null,
    entries: b.entryCount,
    payments: b.settlementCount,
  };
};

export const listCostBooks = defineTool({
  name: "list_cost_books",
  title: "List cost books",
  description:
    "The books cost entries are booked into (for example the apartment, everyday household spending, the car, a trip). Each has a default split for entries that name none, a flag for whether the tax class (deductible) applies to its entries, and the number of entries and recorded payments. The default book is where create_cost books without a book. A group book lists its people, outside the household or not (outside, archivedPeople). Archived books are left out unless includeArchived is true.",
  mode: "read",
  input: { includeArchived: z.boolean().default(false) },
  async handler({ includeArchived }, ctx) {
    const page = await ctx.api.call(endpoints.costBooksList, {
      query: {
        includeArchived: includeArchived ? "true" : "false",
        limit: 200,
      },
    });
    const first = page.items.find((b) => b.isDefault);
    return {
      summary: `${plural(page.items.length, "cost book")}${first ? ` (default: ${first.name})` : ""}.`,
      data: { books: page.items.map(bookRow) },
    };
  },
});

/** The people of a view and the payments that would square them: a group book's own, else the household's members. */
function viewOf(b: CostBalances) {
  const group = Boolean(b.group && b.parties && b.suggestedTransfers);
  return {
    group,
    parties: group ? (b.parties ?? []) : null,
    transfers: group ? (b.suggestedTransfers ?? []) : b.suggestedPayments,
  };
}

function balancesData(b: CostBalances) {
  const m = (n: number) => money(n, b.currency);
  const { group, parties, transfers } = viewOf(b);
  return {
    scope: b.book?.name ?? "all books",
    currency: b.currency,
    group: group ? true : null,
    people: parties
      ? parties.map((p) => partyRow(p, m))
      : b.people.map((p) => ({
          person: p.userName ?? p.userId,
          paid: m(p.paidMinor),
          share: m(p.shareMinor),
          paymentsMade: p.sentMinor ? m(p.sentMinor) : null,
          paymentsReceived: p.receivedMinor ? m(p.receivedMinor) : null,
          balance: m(p.balanceMinor),
        })),
    suggestedPayments: transfers.map((t) => transferRow(t, m)),
    otherCurrencyEntries: b.otherCurrencyCount || null,
    splitEntriesWithoutPayer: b.unassignedPayerCount || null,
    paymentsAcrossAllBooksLeftOut: b.crossBookSettlements?.count
      ? {
          count: b.crossBookSettlements.count,
          total: m(b.crossBookSettlements.totalMinor),
        }
      : null,
  };
}

const owes = (b: CostBalances) => {
  const { transfers } = viewOf(b);
  return transfers.length
    ? transfers
        .map((t) => {
          const row = transferRow(t, (n) => money(n, b.currency));
          return `${row.from} owes ${row.to} ${row.amount}`;
        })
        .join(", ")
    : "everybody is square";
};

export const getBalances = defineTool({
  name: "get_balances",
  title: "Who owes whom",
  description:
    "The running balance of every household member over all time: what each person paid, their share of what was split, the payments they made and received (record_settlement), and the balance (positive = the others owe this person), plus the fewest payments that would square everybody. Covers every book together (group books have balances of their own and are left out), or one book with book (name or id; payments recorded across all books are then left out, paymentsAcrossAllBooksLeftOut says how many). A group book's people include those outside the household. Only the household currency counts: an amount in another currency by its exchange rate, otherCurrencyEntries counts those without one. The per-year settlement in cost_summary is separate and does not include recorded payments.",
  mode: "read",
  input: { book: z.string().optional() },
  async handler({ book }, ctx) {
    const b = book ? await ctx.resolveBook(book) : undefined;
    const [balances, books] = await Promise.all([
      ctx.api.call(endpoints.costsBalances, {
        query: b ? { bookId: b.id } : { all: "true" },
      }),
      b
        ? undefined
        : ctx.api.call(endpoints.costBooksList, {
            query: { includeArchived: "true", limit: 200 },
          }),
    ]);
    const groups = (books?.items ?? []).filter((x) => x.group);
    return {
      summary: `${balances.book?.name ?? "All books"}: ${owes(balances)}.`,
      data: {
        ...balancesData(balances),
        note: groups.length
          ? `Group books have balances of their own and are not included here: ${groups.map((x) => x.name).join(", ")} (ask with book).`
          : null,
      },
    };
  },
});

const invalid = (message: string) => new ToolError("invalid_request", message);

const noRate = (home: string, s: Settlement) =>
  counts(home, s)
    ? ""
    : " It is in another currency without an exchange rate, so it moves no balance until one is set (exchangeRate or convertedAmount; whoami shows the last rates).";

const settlementRow = (s: Settlement, home: string) => ({
  id: s.id,
  date: s.date,
  from: s.fromName ?? s.fromUserId,
  to: s.toName ?? s.toUserId,
  amount: money(s.amountMinor, s.currency),
  exchangeRate: s.exchangeRate,
  converted:
    s.convertedAmountMinor == null
      ? null
      : money(s.convertedAmountMinor, s.convertedCurrency ?? home),
  noRate: counts(home, s) ? null : true,
  outside: outsideNames([
    { name: s.fromName, outside: s.fromOutside === true },
    { name: s.toName, outside: s.toOutside === true },
  ]),
  book: s.bookName,
  note: s.note,
  ...(s.canEdit === false ? { canEdit: false } : {}),
});

export const recordSettlement = defineTool({
  name: "record_settlement",
  title: "Record a payment between two people",
  description:
    "Records that one person paid another to square what they owe each other (\"Ben paid Anna 45.00\"). It is not a cost: it counts in no expense total and only moves the balances. from defaults to the token's user, to is required (names, ids or 'me'; somebody outside the household needs book, a group book with them in it). amount is a positive decimal such as '45.00' in the household currency unless currency is given, then add exchangeRate or convertedAmount as in create_cost, else it moves no balance. book (name or id, archived books allowed) ties the payment to one book, without it the payment settles across all books. date defaults to today. Only the person who receives the payment (the token's user) can record it, or any member when the receiver is somebody outside the household, or an administrator; anybody else gets a 403 error saying who confirms the receipt, so for a payment somebody else receives tell the user that person has to record it. Look at get_balances first to see what is open (a suggested payment with canRecord: false is one the token's user may not record); this answers with what is still open afterwards.",
  mode: "create",
  scopes: ["costs:write"],
  input: {
    to: z.string(),
    from: z.string().optional(),
    amount: z.string().trim().describe("Positive decimal amount, e.g. '45.00'"),
    book: z.string().optional(),
    date: date.optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    exchangeRate: z.string().optional(),
    convertedAmount: z.string().optional(),
    note: z.string().optional(),
  },
  async handler(
    {
      to,
      from,
      amount,
      book,
      date,
      currency,
      exchangeRate,
      convertedAmount,
      note,
    },
    ctx,
  ) {
    const home = ctx.household.currency;
    const unit = currency ?? home;
    const amountMinor = toMinor(amount, unit);
    if (amountMinor <= 0) throw invalid("The amount must be positive");
    const conversion = conversionOf(ctx, exchangeRate, convertedAmount);
    if (unit === home && (exchangeRate ?? convertedAmount) !== undefined) {
      throw invalid(
        `exchangeRate and convertedAmount are for a payment in another currency than ${home}: pass currency.`,
      );
    }
    const b = book ? await ctx.resolveBook(book) : undefined;
    const [receiver, payer] = await Promise.all([
      ctx.resolvePerson(to, b),
      ctx.resolvePerson(from ?? "me", b),
    ]);
    const s = await ctx.api.call(endpoints.settlementsCreate, {
      body: {
        fromUserId: payer.outside ? undefined : payer.id,
        fromParticipantId: payer.outside ? payer.id : undefined,
        toUserId: receiver.outside ? undefined : receiver.id,
        toParticipantId: receiver.outside ? receiver.id : undefined,
        amountMinor,
        currency,
        exchangeRate: conversion.exchangeRate ?? undefined,
        convertedAmountMinor: conversion.convertedAmountMinor ?? undefined,
        date,
        note,
        bookId: b?.id ?? null,
        idempotencyKey: ctx.newKey(),
      },
    });
    const after = await ctx.api.call(endpoints.costsBalances, {
      query: b ? { bookId: b.id } : { all: "true" },
    });
    return {
      summary: `Recorded: ${s.fromName ?? s.fromUserId} paid ${s.toName ?? s.toUserId} ${money(s.amountMinor, s.currency)}${convertedText(s, home)}. Now ${owes(after)}.${noRate(home, s)}`,
      data: {
        ...settlementRow(s, home),
        stillOpen: viewOf(after).transfers.map((t) =>
          transferRow(t, (n) => money(n, after.currency)),
        ),
      },
    };
  },
});

export const listSettlements = defineTool({
  name: "list_settlements",
  title: "List recorded payments",
  description:
    "The payments recorded between people (record_settlement), newest first. Filter by book (name or id; payments across all books are then left out), year and person (me, a name or id: made or received).",
  mode: "read",
  input: {
    book: z.string().optional(),
    year: int.optional(),
    person: z.string().optional(),
    ...paging,
  },
  async handler({ book, person, ...rest }, ctx) {
    const b = book ? await ctx.resolveBook(book) : undefined;
    const p = person ? await ctx.resolvePerson(person, b) : undefined;
    const page = await ctx.api.call(endpoints.settlementsList, {
      query: { ...rest, bookId: b?.id, userId: p?.id, includeOutside: "true" },
    });
    return {
      summary: `${plural(page.items.length, "payment")}.${moreHint(page.nextCursor)}`,
      data: {
        payments: page.items.map((s) =>
          settlementRow(s, ctx.household.currency),
        ),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const updateSettlement = defineTool({
  name: "update_settlement",
  title: "Correct a recorded payment",
  description:
    "Corrects a recorded payment (id from list_settlements); only the fields passed change. Fields as in record_settlement; book: null makes it settle across all books, note and exchangeRate: null clear them. The same rule as record_settlement: only the person who receives the payment, as it is and as it would become (a new to counts too), any member for somebody outside the household, or an administrator; list_settlements marks a payment with canEdit: false when the token's user may not change or delete it.",
  mode: "update",
  scopes: ["costs:write"],
  input: {
    id: z.string(),
    from: z.string().optional(),
    to: z.string().optional(),
    amount: z.string().optional(),
    currency: z.string().optional(),
    exchangeRate: z.string().nullable().optional(),
    convertedAmount: z.string().optional(),
    date: date.optional(),
    book: z.string().nullable().optional(),
    note: z.string().nullable().optional(),
  },
  async handler(
    {
      id,
      from,
      to,
      amount,
      currency,
      exchangeRate,
      convertedAmount,
      date,
      book,
      note,
    },
    ctx,
  ) {
    const home = ctx.household.currency;
    const conversion = conversionOf(ctx, exchangeRate, convertedAmount);
    let payment: Promise<Settlement> | undefined;
    const current = () =>
      (payment ??= ctx.api.call(endpoints.settlementsGet, { params: { id } }));
    const target =
      typeof book === "string"
        ? await ctx.resolveBook(book)
        : book === undefined && (from || to)
          ? await current().then((s) =>
              s.bookId
                ? ctx.api.call(endpoints.costBooksGet, {
                    params: { id: s.bookId },
                  })
                : undefined,
            )
          : undefined;
    const [payer, receiver] = await Promise.all([
      from ? ctx.resolvePerson(from, target) : undefined,
      to ? ctx.resolvePerson(to, target) : undefined,
    ]);
    let amountMinor: number | undefined;
    if (amount !== undefined) {
      amountMinor = toMinor(amount, currency ?? (await current()).currency);
      if (amountMinor <= 0) throw invalid("The amount must be positive");
    }
    const s = await ctx.api.call(endpoints.settlementsUpdate, {
      params: { id },
      body: changes({
        fromUserId: payer && !payer.outside ? payer.id : undefined,
        fromParticipantId: payer?.outside ? payer.id : undefined,
        toUserId: receiver && !receiver.outside ? receiver.id : undefined,
        toParticipantId: receiver?.outside ? receiver.id : undefined,
        amountMinor,
        currency,
        ...conversion,
        date,
        bookId: book === null ? null : target && book ? target.id : undefined,
        note,
      }),
    });
    return {
      summary: `Saved: ${s.fromName ?? s.fromUserId} paid ${s.toName ?? s.toUserId} ${money(s.amountMinor, s.currency)}${convertedText(s, home)} on ${s.date}.${noRate(home, s)}`,
      data: settlementRow(s, home),
    };
  },
});

type Role = "member" | "outside" | "archived" | "removed";

/**
 * The people of a book after `roles` are applied to the ones it has (a book that is not a group has every member): as
 * `PUT /cost-books/{id}/participants` takes them, the ones that stay in their order and the new ones after them. For a
 * new book (nobody yet) only members and outside people can be named. A name that fits a member and a person outside
 * the household (the book may have both) is ambiguous unless the role says which one is meant; the id always does.
 */
async function participantsAfter(
  ctx: ToolContext,
  book: CostBook | undefined,
  roles: Record<string, Role>,
): Promise<CostBookParticipantInput[]> {
  const kept = (book?.participants ?? []).map((p) => ({
    ...p,
    removed: false,
  }));
  const added: CostBookParticipantInput[] = [];
  for (const [ref, role] of Object.entries(roles)) {
    const byId = kept.filter((p) => p.id === ref);
    let hits =
      byId.length > 0 ? byId : kept.filter((p) => sameName(p.name, ref));
    if (hits.length > 1 && (role === "member" || role === "outside")) {
      const fitting = hits.filter((p) => p.outside === (role === "outside"));
      if (fitting.length > 0) hits = fitting;
    }
    if (hits.length > 1) {
      throw ambiguous(
        "Person",
        ref,
        hits.map(
          (p) => `${p.name} (${p.outside ? "outside" : "member"}, ${p.id})`,
        ),
      );
    }
    const hit = hits[0];
    if (role === "archived" || role === "removed") {
      if (!hit) {
        throw new ToolError(
          "not_found",
          `"${ref}" is not in ${book ? `the cost book "${book.name}"` : "this new book"}, so it cannot be ${role}. People: ${kept.map(personLabel).join(", ") || "none"}.`,
        );
      }
      if (role === "removed") hit.removed = true;
      else hit.archived = true;
    } else if (hit) {
      if (hit.outside !== (role === "outside")) {
        throw invalid(
          `"${ref}" is ${hit.outside ? "somebody outside the household" : "a household member"}: give the role ${hit.outside ? "outside" : "member"}.`,
        );
      }
      hit.archived = false;
      hit.removed = false;
    } else if (role === "member") {
      const userId = await ctx.resolveUser(ref);
      const known = kept.find((p) => p.userId === userId);
      if (known) {
        known.archived = false;
        known.removed = false;
      } else added.push({ userId });
    } else {
      added.push({ name: ref.trim() });
    }
  }
  return [
    ...kept
      .filter((p) => !p.removed)
      .map((p) => ({
        ...(p.outside ? { participantId: p.id } : { userId: p.id }),
        archived: p.archived || undefined,
      })),
    ...added,
  ];
}

export const saveCostBook = defineTool({
  name: "save_cost_book",
  title: "Create or change a cost book",
  description:
    "Without book creates a cost book (name required); with book (name or id) changes only the fields passed. defaultSplit is the split of entries that name none, taxRelevant lets entries carry a tax class, isDefault: true makes it the book create_cost uses without a book, archived closes it to new entries (its entries still count) or reopens it. people {name: role} makes a group book of those it names (two at least, never split 'ownership', balances of its own): member (a household member), outside (somebody outside the household, added when new), archived (takes no new entries, stays in what they are part of), removed (refused while they are part of entries or payments). People not named stay, so an empty people changes nothing.",
  mode: "create",
  scopes: ["costs:write"],
  input: {
    book: z.string().optional(),
    name: z.string().optional(),
    defaultSplit: z.enum(["ownership", "equal", "none"]).optional(),
    taxRelevant: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    archived: z.boolean().optional(),
    people: z
      .record(z.string(), z.enum(["member", "outside", "archived", "removed"]))
      .optional(),
  },
  async handler({ book, defaultSplit, archived, people: roles, ...rest }, ctx) {
    // An empty people names nobody: it is not a request to change them (the list of everybody would make a group book).
    const people = roles && Object.keys(roles).length > 0 ? roles : undefined;
    const fields = { ...rest, defaultSplitMode: defaultSplit };
    if (people && (rest.isDefault === true || defaultSplit === "ownership")) {
      // The people come first and make a group book, which refuses both: say so before anything is changed.
      throw invalid(
        "A book with people of its own is a group book: it is never the default book and never splits by ownership. Leave out isDefault: true and defaultSplit: 'ownership', or leave out people.",
      );
    }
    let saved: CostBook;
    if (book) {
      const current = await ctx.resolveBook(book);
      const patch = { ...fields, archived };
      changes({ ...patch, people });
      const list = people
        ? await participantsAfter(ctx, current, people)
        : undefined;
      saved = current;
      if (list) {
        saved = await ctx.api.call(endpoints.costBooksParticipantsPut, {
          params: { id: current.id },
          body: { participants: list },
        });
      }
      if (Object.values(patch).some((v) => v !== undefined)) {
        try {
          saved = await ctx.api.call(endpoints.costBooksUpdate, {
            params: { id: current.id },
            body: patch,
          });
        } catch (err) {
          if (!list || !(err instanceof ApiError || err instanceof ToolError)) {
            throw err;
          }
          // The people are saved already and a request cannot be taken back: say so instead of leaving it a surprise.
          throw new ToolError(
            err.code,
            `${describeError(err).message} The people of the cost book "${current.name}" were already changed; the other fields were not.`,
          );
        }
      }
    } else {
      saved = await ctx.api.call(endpoints.costBooksCreate, {
        body: {
          ...fields,
          name: need(rest.name, "name", "a cost book"),
          participants: people
            ? await participantsAfter(ctx, undefined, people)
            : undefined,
        },
      });
    }
    return {
      summary: `${book ? "Saved" : "Created"} the cost book "${saved.name}".`,
      data: bookRow(saved),
    };
  },
});

export const costBookTools = [
  listCostBooks,
  getBalances,
  recordSettlement,
  listSettlements,
  updateSettlement,
  saveCostBook,
];
