import { and, eq, inArray } from "drizzle-orm";
import {
  COST_CATEGORY_COUNTS_AS_EXPENSE,
  type CostSplitMode,
} from "#lib/api/enums.ts";
import {
  SHARE_BPS_TOTAL,
  type CreateCostRequest,
} from "#lib/api/schemas/costs.ts";
import type { CreateSettlementRequest } from "#lib/api/schemas/settlements.ts";
import { compareIds, minor } from "#lib/money.ts";
import {
  assets,
  costBooks,
  costEntries,
  costEntryShares,
  costEntryTags,
  costTags,
  defects,
  financeSuggestions,
  rooms,
  serviceLog,
  settlements,
  type DB,
} from "#lib/server/db.ts";
import { linkWaitingOffer } from "#lib/server/finance/links.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import { invalidField, type ServiceContext } from "#lib/server/service.ts";
import { clockAt } from "#lib/server/tasks/evaluator.ts";
import { defaultCostBook } from "../books";
import { groupBookIds } from "../people";
import {
  listPeople,
  sharesFor,
  sharesFromAmounts,
  type Person,
  type Share,
} from "../split";

/** Rows per INSERT: well below SQLite's limit of bound variables for the widest table. */
const CHUNK = 200;

function chunks<T>(list: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Which of these ids exist in a table, in reads of 500 ids. */
function existing(
  db: DB,
  table: typeof assets | typeof rooms | typeof defects | typeof serviceLog,
  ids: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const part of chunks([...ids], 500)) {
    for (const row of db
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, part))
      .all()) {
      out.add(row.id);
    }
  }
  return out;
}

/** A request names a household member by `userId`; the import books nobody outside the household. */
function memberOf(
  person: { userId?: string | undefined; participantId?: string | undefined },
  field: string,
): string {
  if (person.userId === undefined || person.participantId !== undefined) {
    throw invalidField(field, "A person is not a member of the household");
  }
  return person.userId;
}

/** A person's split as `resolveSplit` in `costs.ts` freezes it, against the people read once. */
function sharesOf(
  input: CreateCostRequest,
  mode: CostSplitMode,
  people: readonly Person[],
  members: ReadonlyMap<string, Person>,
): Share[] {
  const once = (ids: readonly string[], field: string) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (!members.has(id)) {
        throw invalidField(field, "A person is not a member of the household");
      }
      if (seen.has(id)) throw invalidField(field, "A person appears twice");
      seen.add(id);
    }
  };
  if (input.shares && input.shareAmounts) {
    throw invalidField(
      "shareAmounts",
      "Give either shares or share amounts, not both",
    );
  }
  if (mode === "custom") {
    if (input.participantIds) {
      throw invalidField(
        "participantIds",
        "Participants are only allowed for an equal split",
      );
    }
    if (input.shareAmounts) {
      once(
        input.shareAmounts.map((a) => memberOf(a, "shareAmounts")),
        "shareAmounts",
      );
      const sum = input.shareAmounts.reduce((acc, a) => acc + a.amountMinor, 0);
      if (
        sum !== Math.abs(input.amountMinor) ||
        input.shareAmounts.some(
          (a) => !Number.isSafeInteger(a.amountMinor) || a.amountMinor <= 0,
        )
      ) {
        throw invalidField(
          "shareAmounts",
          "The share amounts must add up to the amount",
        );
      }
      return sharesFromAmounts(
        input.shareAmounts.map((a) => ({
          userId: memberOf(a, "shareAmounts"),
          amountMinor: a.amountMinor,
        })),
      );
    }
    if (input.shares) {
      once(
        input.shares.map((s) => memberOf(s, "shares")),
        "shares",
      );
      if (
        input.shares.reduce((acc, s) => acc + s.shareBps, 0) !== SHARE_BPS_TOTAL
      ) {
        throw invalidField(
          "shares",
          "The shares must add up to 10000 basis points",
        );
      }
      return input.shares
        .map((s) => ({
          userId: memberOf(s, "shares"),
          shareBps: s.shareBps,
          shareMinor: null,
        }))
        .sort((a, b) => compareIds(a.userId, b.userId));
    }
    throw invalidField(
      "shares",
      "Shares or share amounts are required for a custom split",
    );
  }
  if (input.shares) {
    throw invalidField("shares", "Shares are only allowed for a custom split");
  }
  if (input.shareAmounts) {
    throw invalidField(
      "shareAmounts",
      "Share amounts are only allowed for a custom split",
    );
  }
  if (input.outsideParticipantIds) {
    throw invalidField(
      "outsideParticipantIds",
      "A person is not a member of the household",
    );
  }
  if (input.participantIds) {
    if (mode !== "equal") {
      throw invalidField(
        "participantIds",
        "Participants are only allowed for an equal split",
      );
    }
    once(input.participantIds, "participantIds");
    return sharesFor(
      "equal",
      input.participantIds.map((id) => members.get(id) as Person),
    );
  }
  return sharesFor(mode, people);
}

/**
 * Books many entries at once, inside the caller's transaction, exactly as `insertCost` (`costs.ts`) books each of them
 * (`bulk.test.ts` compares the rows both write): the same checks (references, payer, an open book, the split, the tax
 * class, the tags), the same columns, frozen shares and tags, and a waiting finance offer of the payer is linked as
 * `linkWaitingOffer` does. What every entry is checked against (people, books, tags, the referenced devices, rooms,
 * defects and service log entries, who has pending offers) is read once, and the rows go in as multi-row inserts, so
 * booking 10'000 entries costs a few hundred statements instead of tens of thousands. Requests that tie an entry to a
 * finance suggestion or a receipt task are not for this path. Answers the new ids in the order of the requests.
 */
export function insertCostsInBulk(
  ctx: ServiceContext,
  requests: readonly CreateCostRequest[],
  createdBy: string,
): string[] {
  if (requests.length === 0) return [];
  const db = ctx.db;
  const people = listPeople(ctx);
  const members = new Map(people.map((p) => [p.id, p]));
  const books = new Map(
    db
      .select()
      .from(costBooks)
      .all()
      .map((b) => [b.id, b]),
  );
  const groups = groupBookIds(ctx);
  const fallbackBook = requests.some((r) => r.bookId === undefined)
    ? defaultCostBook(ctx)
    : null;
  const tagIds = new Set(
    db
      .select({ id: costTags.id })
      .from(costTags)
      .all()
      .map((t) => t.id),
  );
  const wanted = (pick: (r: CreateCostRequest) => string | null | undefined) =>
    new Set(requests.map(pick).filter((id): id is string => !!id));
  const assetIds = existing(
    db,
    assets,
    wanted((r) => r.assetId),
  );
  const roomIds = existing(
    db,
    rooms,
    wanted((r) => r.roomId),
  );
  const defectIds = wanted((r) => r.defectId);
  const defectLinks = new Map<
    string,
    { assetId: string | null; roomId: string | null }
  >();
  for (const part of chunks([...defectIds], 500)) {
    for (const d of db
      .select({
        id: defects.id,
        assetId: defects.assetId,
        roomId: defects.roomId,
      })
      .from(defects)
      .where(inArray(defects.id, part))
      .all()) {
      defectLinks.set(d.id, { assetId: d.assetId, roomId: d.roomId });
    }
  }
  const logIds = wanted((r) => r.serviceLogId);
  const logAssets = new Map<string, string | null>();
  for (const part of chunks([...logIds], 500)) {
    for (const l of db
      .select({ id: serviceLog.id, assetId: serviceLog.assetId })
      .from(serviceLog)
      .where(inArray(serviceLog.id, part))
      .all()) {
      logAssets.set(l.id, l.assetId);
    }
  }
  const withOffers = new Set(
    db
      .selectDistinct({ userId: financeSuggestions.userId })
      .from(financeSuggestions)
      .where(
        and(
          eq(financeSuggestions.kind, "cost"),
          eq(financeSuggestions.status, "pending"),
        ),
      )
      .all()
      .map((r) => r.userId),
  );
  const household = requests.some((r) => r.currency === undefined)
    ? getHousehold(ctx).currency
    : null;

  const entryRows: (typeof costEntries.$inferInsert)[] = [];
  const shareRows: (typeof costEntryShares.$inferInsert)[] = [];
  const tagRows: (typeof costEntryTags.$inferInsert)[] = [];
  const toLink: string[] = [];
  const ids: string[] = [];
  for (const input of requests) {
    if (
      input.receiptTaskId !== undefined ||
      input.financeSuggestionId !== undefined ||
      input.payers !== undefined ||
      input.paidByParticipantId !== undefined ||
      input.exchangeRate !== undefined ||
      input.convertedAmountMinor !== undefined
    ) {
      throw new Error("insertCostsInBulk books plain entries only");
    }
    if (input.assetId && !assetIds.has(input.assetId)) {
      throw invalidField("assetId", "Asset does not exist");
    }
    if (input.roomId && !roomIds.has(input.roomId)) {
      throw invalidField("roomId", "Room does not exist");
    }
    if (input.defectId && !defectLinks.has(input.defectId)) {
      throw invalidField("defectId", "Defect does not exist");
    }
    if (input.serviceLogId && !logAssets.has(input.serviceLogId)) {
      throw invalidField("serviceLogId", "Service log entry does not exist");
    }
    if (input.paidByUserId && !members.has(input.paidByUserId)) {
      throw invalidField("paidByUserId", "User does not exist");
    }
    const book =
      input.bookId === undefined ? fallbackBook : books.get(input.bookId);
    if (!book) throw invalidField("bookId", "Cost book does not exist");
    if (groups.has(book.id)) {
      throw invalidField(
        "bookId",
        "A cost book with people outside the household takes no imported entries",
      );
    }
    if (book.archivedAt !== null) {
      throw invalidField(
        "bookId",
        "This cost book is archived; restore it to book into it",
      );
    }
    const splitMode = input.splitMode ?? book.defaultSplitMode;
    const shares = sharesOf(input, splitMode, people, members);
    if (!book.taxRelevant && input.deductible !== "unknown") {
      throw invalidField(
        "deductible",
        "The tax class only applies to cost books that are tax relevant",
      );
    }
    const entryTags = [...new Set(input.tagIds ?? [])];
    if (entryTags.some((t) => !tagIds.has(t))) {
      throw invalidField("tagIds", "A tag does not exist");
    }
    let assetId = input.assetId ?? null;
    let roomId = input.roomId ?? null;
    if (input.serviceLogId && assetId === null) {
      assetId = logAssets.get(input.serviceLogId) ?? null;
    }
    if (input.defectId && (assetId === null || roomId === null)) {
      const defect = defectLinks.get(input.defectId);
      assetId ??= defect?.assetId ?? null;
      roomId ??= defect?.roomId ?? null;
    }
    const id = crypto.randomUUID();
    ids.push(id);
    entryRows.push({
      id,
      bookId: book.id,
      date: input.date ?? clockAt(ctx.now).today,
      title: input.title,
      amountMinor: minor(input.amountMinor),
      currency: input.currency ?? (household as string),
      category: input.category,
      assetId,
      roomId,
      defectId: input.defectId ?? null,
      serviceLogId: input.serviceLogId ?? null,
      payee: input.payee ?? null,
      notes: input.notes ?? null,
      paidByUserId: input.paidByUserId ?? null,
      splitMode,
      countsAsExpense:
        input.countsAsExpense ??
        COST_CATEGORY_COUNTS_AS_EXPENSE[input.category],
      deductible: input.deductible,
      source: "manual",
      recurrenceId: null,
      recurrenceDate: null,
      providerConnectionId: null,
      providerRef: null,
      providerUrl: null,
      createdBy,
      idempotencyKey: input.idempotencyKey ?? null,
      reviewNeeded: false,
      aiTaskId: null,
      createdAt: new Date(ctx.now),
    });
    for (const s of shares) {
      const exact = s.shareMinor ?? null;
      shareRows.push({
        entryId: id,
        userId: s.userId,
        shareBps: s.shareBps,
        shareMinor: exact === null ? null : minor(exact),
      });
    }
    for (const tagId of entryTags) tagRows.push({ entryId: id, tagId });
    if (input.paidByUserId && withOffers.has(input.paidByUserId))
      toLink.push(id);
  }
  for (const part of chunks(entryRows))
    db.insert(costEntries).values(part).run();
  for (const part of chunks(shareRows, 500)) {
    db.insert(costEntryShares).values(part).run();
  }
  for (const part of chunks(tagRows, 500)) {
    db.insert(costEntryTags).values(part).run();
  }
  // The transaction an entry stands for may be waiting in the payer's inbox, as when it is booked by hand.
  for (const id of toLink) {
    const row = db
      .select()
      .from(costEntries)
      .where(eq(costEntries.id, id))
      .get();
    if (row) linkWaitingOffer({ db }, row);
  }
  return ids;
}

/**
 * Records many payments at once, inside the caller's transaction, exactly as `createSettlement` (`settlements.ts`)
 * records each: two different members, a book that exists (archived ones too), the household currency and today by
 * default. Answers the new ids in the order of the requests.
 */
export function insertSettlementsInBulk(
  ctx: ServiceContext,
  requests: readonly CreateSettlementRequest[],
  createdBy: string,
): string[] {
  if (requests.length === 0) return [];
  const db = ctx.db;
  const members = new Set(listPeople(ctx).map((p) => p.id));
  const bookIds = new Set(
    db
      .select({ id: costBooks.id })
      .from(costBooks)
      .all()
      .map((b) => b.id),
  );
  const household = getHousehold(ctx).currency;
  const rows: (typeof settlements.$inferInsert)[] = [];
  const ids: string[] = [];
  const groups = groupBookIds(ctx);
  for (const input of requests) {
    const fromUserId = memberOf(
      { userId: input.fromUserId, participantId: input.fromParticipantId },
      "fromUserId",
    );
    const toUserId = memberOf(
      { userId: input.toUserId, participantId: input.toParticipantId },
      "toUserId",
    );
    if (!members.has(fromUserId)) {
      throw invalidField("fromUserId", "User does not exist");
    }
    if (!members.has(toUserId)) {
      throw invalidField("toUserId", "User does not exist");
    }
    if (fromUserId === toUserId) {
      throw invalidField("toUserId", "A payment needs two different people");
    }
    if (input.bookId && !bookIds.has(input.bookId)) {
      throw invalidField("bookId", "Cost book does not exist");
    }
    if (input.bookId && groups.has(input.bookId)) {
      throw invalidField(
        "bookId",
        "A cost book with people outside the household takes no imported payments",
      );
    }
    if (
      input.exchangeRate !== undefined ||
      input.convertedAmountMinor !== undefined
    ) {
      throw new Error("insertSettlementsInBulk records plain payments only");
    }
    const id = crypto.randomUUID();
    ids.push(id);
    rows.push({
      id,
      bookId: input.bookId ?? null,
      fromUserId,
      toUserId,
      amountMinor: minor(input.amountMinor),
      currency: input.currency ?? household,
      date: input.date ?? clockAt(ctx.now).today,
      note: input.note ?? null,
      createdBy,
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: new Date(ctx.now),
    });
  }
  for (const part of chunks(rows)) db.insert(settlements).values(part).run();
  return ids;
}
