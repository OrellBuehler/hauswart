import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  COST_CATEGORY_COUNTS_AS_EXPENSE,
  type CostCategory,
  type CostCustomSplitBy,
  type CostDeductible,
  type CostSource,
  type CostSplitMode,
} from "#lib/api/enums.ts";
import type {
  CreateCostRequest,
  ListCostsQuery,
  UpdateCostRequest,
} from "#lib/api/schemas/costs.ts";
import { minor } from "#lib/money.ts";
import {
  assertTaskOpenForBooking,
  takeLease,
} from "#lib/server/ai-tasks/booking.ts";
import type { CostTagRef } from "#lib/api/schemas/cost-tags.ts";
import { removeOwnedAttachments } from "#lib/server/attachments/attachments.ts";
import { commentCountSql } from "#lib/server/comments/counts.ts";
import {
  assets,
  costBookParticipants,
  costBooks,
  costEntries,
  costEntryPayers,
  costEntryShares,
  costLinkRemovals,
  defects,
  rooms,
  serviceLog,
  users,
  type DB,
} from "#lib/server/db.ts";
import { emitEvent } from "#lib/server/events.ts";
import {
  claimSuggestion,
  isTiedTo,
  linkWaitingOffer,
  tieSuggestion,
  type TiedOrigin,
} from "#lib/server/finance/links.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import { decodeCursor, pageOf } from "#lib/server/pagination.ts";
import {
  conflict,
  invalidField,
  invalidFieldWith,
  isUniqueViolation,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { clockAt } from "#lib/server/tasks/evaluator.ts";
import {
  defaultCostBook,
  findCostBookRow,
  getCostBookRow,
  requireOpenCostBook,
  type CostBookRow,
} from "./books";
import { costConflict } from "./conflicts";
import {
  carryConversion,
  conversionColumns,
  conversionOfRow,
  resolveConversion,
} from "./conversion";
import { convertParts } from "./ledger";
import { bookSplitRefusal } from "./move";
import { columnsOf, loadRoster, type Roster } from "./people";
import {
  hasPayerRows,
  payerColumns,
  payersByEntry,
  payersOf,
  resolvePayers,
  scalePayers,
  storedPayers,
  type Payer,
} from "./payers";
import {
  amountsFor,
  customSplitBy,
  everybodyOf,
  shareColumns,
  sharesByEntry,
  sharesFor,
  validateCustomShares,
  validateParticipants,
  validateShareAmounts,
  type BpsShare,
  type Share,
  type ShareAmount,
} from "./split";
import {
  getCostTagRow,
  requireTagIds,
  tagsOfEntries,
  writeEntryTags,
} from "./tags";

type Db = Pick<ServiceContext, "db">;

export type CostRow = typeof costEntries.$inferSelect;

export interface CostShareRecord {
  /** The person's id: a member's user id, an outside person's participant id (`outside`). */
  userId: string;
  userName: string | null;
  outside: boolean;
  shareBps: number;
  amountMinor: number;
  /** The part in the household currency, from the entry's frozen conversion; null without one. */
  convertedMinor: number | null;
}

export interface CostPayerRecord {
  userId: string;
  userName: string | null;
  outside: boolean;
  /** What the person paid, signed like the entry. */
  amountMinor: number;
  convertedMinor: number | null;
}

export interface CostRecord extends CostRow {
  /** How a custom split was entered (`amount`: the parts are the stored amounts); null for every other split. */
  customSplitBy: CostCustomSplitBy | null;
  bookName: string;
  bookTaxRelevant: boolean;
  assetName: string | null;
  roomName: string | null;
  defectNumber: number | null;
  defectTitle: string | null;
  serviceLogTitle: string | null;
  paidByName: string | null;
  commentCount: number;
  /** The fuel log entry that booked this entry, which then owns its amount, currency and date. */
  fuelLogId: string | null;
  shares: CostShareRecord[];
  /** Who paid what: one row for a single payer, several for more, none without a payer. */
  payers: CostPayerRecord[];
  tags: CostTagRef[];
}

const payer = alias(users, "payer");

const selectCosts = (db: DB) =>
  db
    .select({
      cost: costEntries,
      bookName: costBooks.name,
      bookTaxRelevant: costBooks.taxRelevant,
      assetName: assets.name,
      roomName: rooms.name,
      defectNumber: defects.number,
      defectTitle: defects.title,
      serviceLogTitle: serviceLog.title,
      paidByName: sql<
        string | null
      >`coalesce(${payer.displayName}, ${payer.username})`,
      commentCount: commentCountSql("cost", costEntries.id),
      fuelLogId: sql<
        string | null
      >`(select fuel_logs.id from fuel_logs where fuel_logs.cost_entry_id = ${costEntries.id} limit 1)`,
      rowid: sql<number>`${costEntries}.rowid`,
    })
    .from(costEntries)
    .innerJoin(costBooks, eq(costBooks.id, costEntries.bookId))
    .leftJoin(assets, eq(assets.id, costEntries.assetId))
    .leftJoin(rooms, eq(rooms.id, costEntries.roomId))
    .leftJoin(defects, eq(defects.id, costEntries.defectId))
    .leftJoin(serviceLog, eq(serviceLog.id, costEntries.serviceLogId))
    .leftJoin(payer, eq(payer.id, costEntries.paidByUserId));

type Joined = ReturnType<ReturnType<typeof selectCosts>["all"]>[number];

/** The names of the people on the given entries: members by their account, outside people by the name of their row. */
function namesOf(
  db: DB,
  shares: readonly { userId: string; outside?: boolean | undefined }[],
  payers: readonly { userId: string; outside?: boolean | undefined }[],
): Map<string, string | null> {
  const members = new Set<string>();
  const outside = new Set<string>();
  for (const p of [...shares, ...payers]) {
    (p.outside ? outside : members).add(p.userId);
  }
  const names = new Map<string, string | null>();
  if (members.size > 0) {
    for (const u of db
      .select({
        id: users.id,
        name: sql<
          string | null
        >`coalesce(${users.displayName}, ${users.username})`,
      })
      .from(users)
      .where(inArray(users.id, [...members]))
      .all()) {
      names.set(u.id, u.name);
    }
  }
  if (outside.size > 0) {
    for (const p of db
      .select({ id: costBookParticipants.id, name: costBookParticipants.name })
      .from(costBookParticipants)
      .where(inArray(costBookParticipants.id, [...outside]))
      .all()) {
      names.set(p.id, p.name);
    }
  }
  return names;
}

interface Reading {
  shares: CostShareRecord[];
  payers: CostPayerRecord[];
  customSplitBy: CostCustomSplitBy | null;
}

/**
 * The frozen shares and the payers of the given entries, with the part of the amount each person bears or paid (and, for an
 * entry with a frozen conversion, the part in the household currency), and how the split was entered.
 */
function peopleOf(db: DB, rows: readonly CostRow[]): Map<string, Reading> {
  const out = new Map<string, Reading>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => r.id);
  const storedShares = db
    .select(shareColumns)
    .from(costEntryShares)
    .where(inArray(costEntryShares.entryId, ids))
    .all();
  const storedPayers = db
    .select(payerColumns)
    .from(costEntryPayers)
    .where(inArray(costEntryPayers.entryId, ids))
    .all();
  const sharesBy = sharesByEntry(storedShares);
  const payersBy = payersByEntry(storedPayers);
  // The payers as the entry has them: its rows, else the member of `paid_by_user_id`, who has no row and may bear nothing.
  const payersOfRow = new Map(
    rows.map((row) => [row.id, payersOf(row, payersBy.get(row.id))]),
  );
  const names = namesOf(
    db,
    [...sharesBy.values()].flat(),
    [...payersOfRow.values()].flat(),
  );
  for (const row of rows) {
    const shares = sharesBy.get(row.id) ?? [];
    const parts = amountsFor(row.amountMinor, shares);
    const payers = payersOfRow.get(row.id) ?? [];
    const sign = row.amountMinor < 0 ? -1 : 1;
    const base = row.baseAmountMinor;
    const sharesConverted =
      base === null
        ? null
        : convertParts(
            parts.map((p) => p.amountMinor),
            base,
          );
    const payersConverted =
      base === null
        ? null
        : convertParts(
            payers.map((p) => p.amountMinor),
            base,
          );
    out.set(row.id, {
      shares: parts.map((a, i) => ({
        userId: a.userId,
        userName: names.get(a.userId) ?? null,
        outside: a.outside === true,
        shareBps: a.shareBps,
        amountMinor: a.amountMinor,
        convertedMinor:
          sharesConverted === null ? null : (sharesConverted[i] as number),
      })),
      payers: payers.map((p, i) => ({
        userId: p.userId,
        userName: names.get(p.userId) ?? null,
        outside: p.outside === true,
        amountMinor: sign * p.amountMinor,
        convertedMinor:
          payersConverted === null ? null : (payersConverted[i] as number),
      })),
      customSplitBy: customSplitBy(row, shares),
    });
  }
  return out;
}

function toRecords(db: DB, joined: readonly Joined[]): CostRecord[] {
  const people = peopleOf(
    db,
    joined.map((j) => j.cost),
  );
  const tags = tagsOfEntries(
    db,
    joined.map((j) => j.cost.id),
  );
  return joined.map((j) => ({
    ...j.cost,
    customSplitBy: people.get(j.cost.id)?.customSplitBy ?? null,
    bookName: j.bookName,
    bookTaxRelevant: j.bookTaxRelevant,
    assetName: j.assetName,
    roomName: j.roomName,
    defectNumber: j.defectNumber,
    defectTitle: j.defectTitle,
    serviceLogTitle: j.serviceLogTitle,
    paidByName: j.paidByName,
    commentCount: Number(j.commentCount),
    fuelLogId: j.fuelLogId,
    shares: people.get(j.cost.id)?.shares ?? [],
    payers: people.get(j.cost.id)?.payers ?? [],
    tags: tags.get(j.cost.id) ?? [],
  }));
}

export function findCost(ctx: Db, id: string): CostRecord | undefined {
  const row = selectCosts(ctx.db).where(eq(costEntries.id, id)).get();
  return row ? toRecords(ctx.db, [row])[0] : undefined;
}

export function getCost(ctx: Db, id: string): CostRecord {
  const cost = findCost(ctx, id);
  if (!cost) throw notFound("Cost entry");
  return cost;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export const yearRange = (year: number) => ({
  from: `${String(year).padStart(4, "0")}-01-01`,
  to: `${String(year).padStart(4, "0")}-12-31`,
});

/** Entries that carry the tag; written against the table by name so any query over `cost_entries` can use it. */
export const hasTag = (tagId: string): SQL =>
  sql`exists (select 1 from cost_entry_tags where cost_entry_tags.entry_id = cost_entries.id and cost_entry_tags.tag_id = ${tagId})`;

function whereOf(filter: ListCostsQuery, viewerId: string): SQL[] {
  const where: SQL[] = [];
  if (filter.year !== undefined) {
    const { from, to } = yearRange(filter.year);
    where.push(
      sql`${costEntries.date} >= ${from}`,
      sql`${costEntries.date} <= ${to}`,
    );
  }
  if (filter.from) where.push(sql`${costEntries.date} >= ${filter.from}`);
  if (filter.to) where.push(sql`${costEntries.date} <= ${filter.to}`);
  if (filter.bookId) where.push(eq(costEntries.bookId, filter.bookId));
  if (filter.category) where.push(eq(costEntries.category, filter.category));
  if (filter.assetId) where.push(eq(costEntries.assetId, filter.assetId));
  if (filter.roomId) where.push(eq(costEntries.roomId, filter.roomId));
  if (filter.defectId) where.push(eq(costEntries.defectId, filter.defectId));
  if (filter.paidBy) {
    const who = filter.paidBy === "me" ? viewerId : filter.paidBy;
    // An entry with several payers names the one who paid most in its column: the others are in the payer rows.
    where.push(
      or(
        eq(costEntries.paidByUserId, who),
        sql`exists (select 1 from cost_entry_payers where cost_entry_payers.entry_id = cost_entries.id and (cost_entry_payers.user_id = ${who} or cost_entry_payers.participant_id = ${who}))`,
      ) as SQL,
    );
  }
  if (filter.tagId) where.push(hasTag(filter.tagId));
  if (filter.reviewNeeded !== undefined) {
    where.push(eq(costEntries.reviewNeeded, filter.reviewNeeded));
  }
  if (filter.q) {
    const pattern = `%${escapeLike(filter.q.toLowerCase())}%`;
    where.push(
      or(
        sql`lower(${costEntries.title}) like ${pattern} escape '\\'`,
        sql`lower(${costEntries.payee}) like ${pattern} escape '\\'`,
        sql`lower(${costEntries.notes}) like ${pattern} escape '\\'`,
      ) as SQL,
    );
  }
  return where;
}

const cursorSchema = z.object({
  d: z.string(),
  t: z.number().int(),
  r: z.number().int(),
});

/**
 * Newest first by date, then by when it was entered; keyset pages on (date, createdAt, rowid). A `bookId` that names no
 * book is a 404, not an empty list.
 */
export function listCosts(
  ctx: Db,
  filter: Omit<ListCostsQuery, "cursor" | "limit">,
  page: { cursor?: string; limit: number },
  viewerId: string,
) {
  if (filter.bookId) getCostBookRow(ctx, filter.bookId);
  if (filter.tagId) getCostTagRow(ctx, filter.tagId);
  const where = whereOf(filter as ListCostsQuery, viewerId);
  if (page.cursor) {
    const at = decodeCursor(page.cursor, cursorSchema);
    where.push(
      or(
        lt(costEntries.date, at.d),
        and(
          eq(costEntries.date, at.d),
          or(
            lt(costEntries.createdAt, new Date(at.t)),
            and(
              eq(costEntries.createdAt, new Date(at.t)),
              lt(sql`${costEntries}.rowid`, at.r),
            ),
          ),
        ),
      ) as SQL,
    );
  }
  const rows = selectCosts(ctx.db)
    .where(and(...where))
    .orderBy(
      desc(costEntries.date),
      desc(costEntries.createdAt),
      desc(sql`${costEntries}.rowid`),
    )
    .limit(page.limit + 1)
    .all();
  const paged = pageOf(rows, page.limit, (r) => ({
    d: r.cost.date,
    t: r.cost.createdAt.getTime(),
    r: r.rowid,
  }));
  return {
    items: toRecords(ctx.db, paged.items),
    nextCursor: paged.nextCursor,
  };
}

function assertRef(
  ctx: Db,
  table: typeof assets | typeof rooms | typeof defects | typeof serviceLog,
  id: string | null | undefined,
  field: string,
  label: string,
) {
  if (!id) return;
  const hit = ctx.db
    .select({ id: table.id })
    .from(table)
    .where(eq(table.id, id))
    .get();
  if (!hit) throw invalidField(field, `${label} does not exist`);
}

/** What a finance provider adds to an entry booked from one of its items. */
export interface ProviderOrigin {
  /** Where the entry came from; absent for an entry made by hand and tied to a suggestion afterwards. */
  source?: Exclude<CostSource, "manual" | "recurring">;
  connectionId: string;
  ref: string;
  url: string | null;
}

/** What a request says about the split besides its mode. */
interface SplitInput {
  shares?: readonly BpsShare[] | undefined;
  shareAmounts?: readonly ShareAmount[] | undefined;
  participantIds?: readonly string[] | undefined;
  outsideParticipantIds?: readonly string[] | undefined;
}

/**
 * The frozen shares for a split, among the people of the book (`roster`). `participantIds` (members) and
 * `outsideParticipantIds` (people outside the household, group books only) narrow an `equal` split to those people
 * (everybody who is not archived without them); `shares` (percent) and `shareAmounts` (exact parts, adding up to the
 * absolute value of `amountMinor`) belong to `custom` alone, which needs exactly one of them. A group book has no
 * `ownership` split: the people outside the household own nothing of the apartment (400 on `splitMode`). `keep` are the
 * people the entry has already, who may stay named although archived.
 */
function resolveSplit(
  ctx: Db,
  mode: CostSplitMode,
  split: SplitInput,
  amountMinor: number,
  roster: Roster,
  keep?: ReadonlySet<string>,
): Share[] {
  const {
    shares: custom,
    shareAmounts,
    participantIds,
    outsideParticipantIds,
  } = split;
  if (custom && shareAmounts) {
    throw invalidField(
      "shareAmounts",
      "Give either shares or share amounts, not both",
    );
  }
  if (mode === "ownership" && roster.group) {
    throw invalidField(
      "splitMode",
      "A cost book with people outside the household has no ownership split: use equal, custom or none",
    );
  }
  if (mode === "custom") {
    if (!custom && !shareAmounts) {
      throw invalidField(
        "shares",
        "Shares or share amounts are required for a custom split",
      );
    }
    if (participantIds || outsideParticipantIds) {
      throw invalidField(
        participantIds ? "participantIds" : "outsideParticipantIds",
        "Participants are only allowed for an equal split",
      );
    }
    return shareAmounts
      ? validateShareAmounts(ctx, shareAmounts, amountMinor, roster, keep)
      : validateCustomShares(ctx, custom as readonly BpsShare[], roster, keep);
  }
  if (custom) {
    throw invalidField("shares", "Shares are only allowed for a custom split");
  }
  if (shareAmounts) {
    throw invalidField(
      "shareAmounts",
      "Share amounts are only allowed for a custom split",
    );
  }
  if (participantIds || outsideParticipantIds) {
    if (mode !== "equal") {
      throw invalidField(
        participantIds ? "participantIds" : "outsideParticipantIds",
        "Participants are only allowed for an equal split",
      );
    }
    return sharesFor(
      "equal",
      validateParticipants(
        ctx,
        participantIds ?? [],
        outsideParticipantIds ?? [],
        roster,
        keep,
      ),
    );
  }
  return sharesFor(mode, everybodyOf(roster));
}

/**
 * The tax class means something in a tax relevant book only. Anywhere else a class other than `unknown` is a 400 on
 * `deductible`, except the one the entry already has (a book that stopped being tax relevant keeps what its entries
 * say, and sending that back is no change).
 */
function assertDeductible(
  book: Pick<CostBookRow, "taxRelevant">,
  deductible: CostDeductible,
  current: CostDeductible = "unknown",
) {
  if (!book.taxRelevant && deductible !== "unknown" && deductible !== current) {
    throw invalidField(
      "deductible",
      "The tax class only applies to cost books that are tax relevant",
    );
  }
}

/** Replaces the frozen shares of an entry; exact amounts are written only where the shares carry them. */
function writeShares(db: DB, entryId: string, shares: readonly Share[]) {
  db.delete(costEntryShares).where(eq(costEntryShares.entryId, entryId)).run();
  if (shares.length > 0) {
    db.insert(costEntryShares)
      .values(
        shares.map((s) => ({
          entryId,
          ...columnsOf({ id: s.userId, outside: s.outside === true }),
          shareBps: s.shareBps,
          shareMinor: s.shareMinor === null ? null : minor(s.shareMinor),
        })),
      )
      .run();
  }
}

/** Replaces the payer rows of an entry (`storedPayers` decides which payers are rows at all). */
function writePayers(db: DB, entryId: string, rows: readonly Payer[]) {
  db.delete(costEntryPayers).where(eq(costEntryPayers.entryId, entryId)).run();
  if (rows.length > 0) {
    db.insert(costEntryPayers)
      .values(
        rows.map((p) => ({
          entryId,
          ...columnsOf({ id: p.userId, outside: p.outside === true }),
          amountMinor: minor(p.amountMinor),
        })),
      )
      .run();
  }
}

/**
 * Everything a new entry is checked against before it is written: the references exist, the book takes entries, the
 * people (bearers and payers) are people of the book, the split and the tags are valid for the tax class. Answers what
 * the entry is split by and who paid it.
 */
function prepareCost(
  ctx: Db,
  input: CreateCostRequest,
  currentDeductible?: CostDeductible,
) {
  assertRef(ctx, assets, input.assetId, "assetId", "Asset");
  assertRef(ctx, rooms, input.roomId, "roomId", "Room");
  assertRef(ctx, defects, input.defectId, "defectId", "Defect");
  assertRef(
    ctx,
    serviceLog,
    input.serviceLogId,
    "serviceLogId",
    "Service log entry",
  );
  const book = input.bookId
    ? requireOpenCostBook(ctx, input.bookId)
    : defaultCostBook(ctx);
  const roster = loadRoster(ctx, book.id);
  const payers = resolvePayers(roster, input, input.amountMinor) ?? [];
  const splitMode = input.splitMode ?? book.defaultSplitMode;
  const shares = resolveSplit(ctx, splitMode, input, input.amountMinor, roster);
  assertDeductible(book, input.deductible, currentDeductible);
  const tagIds = requireTagIds(ctx, input.tagIds ?? []);
  return { book, roster, splitMode, shares, payers, tagIds };
}

/**
 * Checks a template of entries (a recurring cost) as booking it would, and writes nothing. `currentDeductible` is the tax
 * class the template has already: repeating it is no change, so it passes even where the book has no tax class any more.
 */
export function checkCostTemplate(
  ctx: Db,
  input: CreateCostRequest,
  currentDeductible?: CostDeductible,
): void {
  prepareCost(ctx, input, currentDeductible);
}

/**
 * Books a cost. The split is frozen with the entry: a `custom` split takes `shares` (percent) or `shareAmounts` (each
 * person's exact part, positive minor units adding up to the absolute amount; stored with basis points derived from
 * them). Defaults: today, the household currency, and the asset or room of the linked service log entry or defect.
 * `input` is what `createCostRequestSchema` answers: parse anything from outside with it first.
 */
export function createCost(
  ctx: ServiceContext,
  input: CreateCostRequest,
  createdBy: string | null,
  origin?: ProviderOrigin,
  recurrence?: { id: string; date: string },
): CostRecord {
  return getCost(ctx, insertCost(ctx, input, createdBy, origin, recurrence));
}

/**
 * `createCost` without reading the new entry back: answers its id. For bookings of many entries at once (the spreadsheet
 * import), where the read-back is most of the work and nobody looks at the result.
 */
export function insertCost(
  ctx: ServiceContext,
  input: CreateCostRequest,
  createdBy: string | null,
  origin?: ProviderOrigin,
  recurrence?: { id: string; date: string },
): string {
  const { book, splitMode, shares, payers, tagIds } = prepareCost(ctx, input);
  if (input.receiptTaskId) assertTaskOpenForBooking(ctx, input.receiptTaskId);
  const household = getHousehold(ctx).currency;
  const currency = input.currency ?? household;
  const conversion =
    resolveConversion(input, input.amountMinor, currency, household) ?? null;
  const paid = storedPayers(payers);
  const tied: TiedOrigin | undefined = input.financeSuggestionId
    ? claimSuggestion(ctx, createdBy, input.financeSuggestionId, {
        amountMinor: input.amountMinor,
        currency,
        createdBy,
      }).origin
    : undefined;
  const provider: ProviderOrigin | undefined =
    origin ?? (tied ? { ...tied } : undefined);

  let assetId = input.assetId ?? null;
  let roomId = input.roomId ?? null;
  if (input.serviceLogId && assetId === null) {
    assetId =
      ctx.db
        .select({ assetId: serviceLog.assetId })
        .from(serviceLog)
        .where(eq(serviceLog.id, input.serviceLogId))
        .get()?.assetId ?? null;
  }
  if (input.defectId && (assetId === null || roomId === null)) {
    const defect = ctx.db
      .select({ assetId: defects.assetId, roomId: defects.roomId })
      .from(defects)
      .where(eq(defects.id, input.defectId))
      .get();
    assetId ??= defect?.assetId ?? null;
    roomId ??= defect?.roomId ?? null;
  }

  let id: string;
  try {
    id = ctx.db.transaction((tx) => {
      const inserted = tx
        .insert(costEntries)
        .values({
          bookId: book.id,
          date: input.date ?? clockAt(ctx.now).today,
          title: input.title,
          amountMinor: minor(input.amountMinor),
          currency,
          category: input.category,
          assetId,
          roomId,
          defectId: input.defectId ?? null,
          serviceLogId: input.serviceLogId ?? null,
          payee: input.payee ?? null,
          notes: input.notes ?? null,
          paidByUserId: paid.paidByUserId,
          ...conversionColumns(conversion),
          splitMode,
          countsAsExpense:
            input.countsAsExpense ??
            COST_CATEGORY_COUNTS_AS_EXPENSE[input.category],
          deductible: input.deductible,
          source: provider?.source ?? (recurrence ? "recurring" : "manual"),
          recurrenceId: recurrence?.id ?? null,
          recurrenceDate: recurrence?.date ?? null,
          providerConnectionId: provider?.connectionId ?? null,
          providerRef: provider?.ref ?? null,
          providerUrl: provider?.url ?? null,
          createdBy,
          idempotencyKey: input.idempotencyKey ?? null,
          // booked on the strength of a receipt somebody else read: a person confirms it once
          reviewNeeded: input.receiptTaskId !== undefined,
          aiTaskId: input.receiptTaskId ?? null,
          createdAt: new Date(ctx.now),
        })
        .returning()
        .get();
      const row = inserted.id;
      writeShares(tx as unknown as DB, row, shares);
      writePayers(tx as unknown as DB, row, paid.rows);
      writeEntryTags(tx as unknown as DB, row, tagIds);
      // The transaction this entry stands for may be waiting in the payer's inbox already.
      if (!provider) linkWaitingOffer({ db: tx as unknown as DB }, inserted);
      if (input.financeSuggestionId) {
        tieSuggestion(
          { db: tx as unknown as DB },
          input.financeSuggestionId,
          row,
        );
      }
      if (input.receiptTaskId) {
        takeLease(
          { db: tx as unknown as DB, now: ctx.now },
          input.receiptTaskId,
          createdBy,
        );
      }
      return row;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // The key's own index is for `recordCost` to answer; the provider's index means the item is booked already.
      if (
        createdBy &&
        input.idempotencyKey &&
        findCostByKey(ctx, createdBy, input.idempotencyKey)
      ) {
        throw err;
      }
      if (recurrence) throw conflict("This occurrence is already booked");
      throw costConflict(
        "suggestion_decided",
        "This item of the finance provider is already booked",
      );
    }
    throw err;
  }
  if (provider) {
    emitEvent("financeLinksPending", {
      ctx,
      connectionId: provider.connectionId,
    });
  }
  return id;
}

/** The entry the person booked with this key, if any. */
export function findCostByKey(
  ctx: Db,
  createdBy: string,
  key: string,
): CostRecord | undefined {
  const row = selectCosts(ctx.db)
    .where(
      and(
        eq(costEntries.createdBy, createdBy),
        eq(costEntries.idempotencyKey, key),
      ),
    )
    .get();
  return row ? toRecords(ctx.db, [row])[0] : undefined;
}

/**
 * Whether the split a retry names is the entry's: the mode when it names one; with `shares` a custom split entered in
 * percent with the same basis points per person; with `shareAmounts` one entered as amounts with the same amount per
 * person (magnitudes, also for a refund); with `participantIds` and `outsideParticipantIds` the same people bear the
 * entry. A retry that names no split accepts whatever the first request got. People are told apart by their person id:
 * a member's user id, an outside person's participant id.
 */
function sameSplit(existing: CostRecord, input: CreateCostRequest): boolean {
  if (input.splitMode !== undefined && existing.splitMode !== input.splitMode) {
    return false;
  }
  const bearers = new Map(existing.shares.map((s) => [s.userId, s]));
  const idOf = (p: {
    userId?: string | undefined;
    participantId?: string | undefined;
  }) => (p.participantId ?? p.userId) as string;
  if (input.shares !== undefined) {
    if (
      existing.splitMode !== "custom" ||
      existing.customSplitBy !== "percent"
    ) {
      return false;
    }
    if (
      input.shares.length !== bearers.size ||
      !input.shares.every((s) => bearers.get(idOf(s))?.shareBps === s.shareBps)
    ) {
      return false;
    }
  }
  if (input.shareAmounts !== undefined) {
    if (existing.customSplitBy !== "amount") return false;
    if (
      input.shareAmounts.length !== bearers.size ||
      !input.shareAmounts.every((s) => {
        const bearer = bearers.get(idOf(s));
        return (
          bearer !== undefined && Math.abs(bearer.amountMinor) === s.amountMinor
        );
      })
    ) {
      return false;
    }
  }
  if (
    input.participantIds !== undefined ||
    input.outsideParticipantIds !== undefined
  ) {
    const named = new Set([
      ...(input.participantIds ?? []),
      ...(input.outsideParticipantIds ?? []),
    ]);
    if (
      named.size !== bearers.size ||
      ![...named].every((id) => bearers.has(id))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Whether the payers a retry names are the entry's: `paidByUserId` (a member, or null for nobody) and
 * `paidByParticipantId` (an outside person) that one person paid all of it, `payers` the same people with the same
 * amounts (magnitudes). A retry that names no payer accepts whatever the first request got.
 */
function samePayers(existing: CostRecord, input: CreateCostRequest): boolean {
  const paid = new Map(
    existing.payers.map((p) => [p.userId, Math.abs(p.amountMinor)]),
  );
  const whole = Math.abs(existing.amountMinor);
  if (input.payers !== undefined) {
    return (
      input.payers.length === paid.size &&
      input.payers.every(
        (p) =>
          paid.get((p.participantId ?? p.userId) as string) === p.amountMinor,
      )
    );
  }
  if (input.paidByParticipantId !== undefined) {
    return paid.size === 1 && paid.get(input.paidByParticipantId) === whole;
  }
  if (input.paidByUserId === undefined) return true;
  if (input.paidByUserId === null) return paid.size === 0;
  return paid.size === 1 && paid.get(input.paidByUserId) === whole;
}

/**
 * Whether the conversion a retry names is the entry's: the rate as it was entered, or the converted amount (a
 * magnitude). A retry that names none accepts whatever the first request got.
 */
function sameConversion(existing: CostRecord, input: CreateCostRequest) {
  if (input.exchangeRate !== undefined) {
    return existing.exchangeRate === input.exchangeRate;
  }
  if (input.convertedAmountMinor !== undefined) {
    return (
      existing.baseAmountMinor !== null &&
      Math.abs(existing.baseAmountMinor) === input.convertedAmountMinor
    );
  }
  return true;
}

/**
 * A retry names the same entry: same amount, currency, category, title and receipt task, the same book, date and
 * payers when the retry names them (a request that left them to the defaults accepts whatever the first one got), the
 * same split as far as the retry names one (`sameSplit`) and the same conversion as far as it names one. Notes, payee,
 * device and the other links do not count.
 */
export function sameCostRequest(
  ctx: Db,
  existing: CostRecord,
  input: CreateCostRequest,
): boolean {
  return (
    existing.amountMinor === input.amountMinor &&
    existing.currency === (input.currency ?? getHousehold(ctx).currency) &&
    existing.category === input.category &&
    existing.title === input.title &&
    (input.bookId === undefined || existing.bookId === input.bookId) &&
    (input.date === undefined || existing.date === input.date) &&
    samePayers(existing, input) &&
    existing.aiTaskId === (input.receiptTaskId ?? null) &&
    sameSplit(existing, input) &&
    sameConversion(existing, input)
  );
}

/** The entries the person booked with these keys, by key (one read per 500 keys). */
export function findCostsByKeys(
  ctx: Db,
  createdBy: string,
  keys: readonly string[],
): Map<string, CostRecord> {
  const out = new Map<string, CostRecord>();
  for (let i = 0; i < keys.length; i += 500) {
    const rows = selectCosts(ctx.db)
      .where(
        and(
          eq(costEntries.createdBy, createdBy),
          inArray(costEntries.idempotencyKey, keys.slice(i, i + 500)),
        ),
      )
      .all();
    for (const record of toRecords(ctx.db, rows)) {
      out.set(record.idempotencyKey as string, record);
    }
  }
  return out;
}

/**
 * `createCost` for a request that may be sent twice. With an `idempotencyKey` the person's earlier entry with that key is
 * returned (`replayed`) and nothing is booked; the same key for a different entry is a 409. Once the entry is deleted its
 * key is free again. Without a key (or without a person) every call books an entry.
 */
export function recordCost(
  ctx: ServiceContext,
  input: CreateCostRequest,
  createdBy: string | null,
): { cost: CostRecord; replayed: boolean } {
  const key = input.idempotencyKey;
  const replay = () => {
    if (!key || createdBy === null) return null;
    const existing = findCostByKey(ctx, createdBy, key);
    if (!existing) return null;
    if (!sameCostRequest(ctx, existing, input)) {
      throw costConflict(
        "idempotency_key_reused",
        "This idempotency key was used for another cost entry",
      );
    }
    return { cost: existing, replayed: true };
  };
  const first = replay();
  if (first) return first;
  try {
    return { cost: createCost(ctx, input, createdBy), replayed: false };
  } catch (err) {
    if (key && isUniqueViolation(err)) {
      const raced = replay();
      if (raced) return raced;
    }
    throw err;
  }
}

/**
 * Changes an entry. An entry a fuel log entry booked keeps its amount, currency, date and device as
 * the fuel log entry has them: asking for other values is a 409 `conflict` with `details.fuelLogId`
 * (repeating the current ones is fine, and everything else stays editable). Only that fuel log
 * entry, saying so in `options.fuelLogId`, may move the amount, currency and date; it does so from
 * its own update, which never sends a device (that stays the vehicle).
 *
 * The split: `shareAmounts` replace it (checked against the amount after the change), `shares`, `participantIds` or a
 * mode other than `custom` replace it too and leave no exact amounts behind. An amount whose size changes without new
 * `shareAmounts` drops the exact amounts of a split entered as amounts (they would no longer add up) and keeps the frozen
 * basis points, so the entry stays `custom` and is split in proportion; that goes for every caller, the fuel log included.
 */
export function updateCost(
  ctx: ServiceContext,
  id: string,
  patch: UpdateCostRequest,
  options: { fuelLogId?: string; userId?: string } = {},
): CostRecord {
  const current = getCost(ctx, id);
  if (
    current.fuelLogId !== null &&
    current.fuelLogId !== options.fuelLogId &&
    ((patch.amountMinor !== undefined &&
      patch.amountMinor !== current.amountMinor) ||
      (patch.currency !== undefined && patch.currency !== current.currency) ||
      (patch.date !== undefined && patch.date !== current.date) ||
      (patch.assetId !== undefined && patch.assetId !== current.assetId))
  ) {
    throw conflict(
      "This cost entry was booked by a fuel log entry; change its amount, currency and date there, its device is the vehicle and stays",
      { fuelLogId: current.fuelLogId },
    );
  }
  if (patch.assetId !== undefined) {
    assertRef(ctx, assets, patch.assetId, "assetId", "Asset");
  }
  if (patch.roomId !== undefined) {
    assertRef(ctx, rooms, patch.roomId, "roomId", "Room");
  }
  if (patch.defectId !== undefined) {
    assertRef(ctx, defects, patch.defectId, "defectId", "Defect");
  }
  if (patch.serviceLogId !== undefined) {
    assertRef(
      ctx,
      serviceLog,
      patch.serviceLogId,
      "serviceLogId",
      "Service log entry",
    );
  }

  const moved = patch.bookId !== undefined && patch.bookId !== current.bookId;
  const book = moved
    ? requireOpenCostBook(ctx, patch.bookId as string)
    : (findCostBookRow(ctx, current.bookId) as CostBookRow);
  const roster = loadRoster(ctx, book.id);
  // The people the entry has already may stay named although they are archived in the book by now.
  const keep = new Set([
    ...current.shares.map((s) => s.userId),
    ...current.payers.map((p) => p.userId),
  ]);
  if (patch.deductible !== undefined) {
    assertDeductible(book, patch.deductible, current.deductible);
  }
  // What an entry says about its tax class means nothing in a book without one: moving it there starts over.
  const resetDeductible =
    moved &&
    !book.taxRelevant &&
    patch.deductible === undefined &&
    current.deductible !== "unknown";

  const {
    shares: customShares,
    shareAmounts,
    participantIds,
    outsideParticipantIds,
    splitMode,
    amountMinor,
    paidByUserId,
    paidByParticipantId,
    payers: payersPatch,
    exchangeRate,
    convertedAmountMinor,
    tagIds: tagIdsPatch,
    financeSuggestionId,
    ...fields
  } = patch;
  const nextAmount = amountMinor ?? current.amountMinor;
  const nextCurrency = patch.currency ?? current.currency;
  const household = getHousehold(ctx).currency;
  const tagIds =
    tagIdsPatch === undefined ? undefined : requireTagIds(ctx, tagIdsPatch);
  let tied: TiedOrigin | undefined;
  if (
    financeSuggestionId !== undefined &&
    !(
      options.userId !== undefined &&
      isTiedTo(ctx, options.userId, financeSuggestionId, id)
    )
  ) {
    if (current.providerRef !== null || current.providerConnectionId !== null) {
      throw costConflict(
        "entry_tied",
        "This cost entry is tied to a finance item already",
      );
    }
    tied = claimSuggestion(ctx, options.userId ?? null, financeSuggestionId, {
      amountMinor: patch.amountMinor ?? current.amountMinor,
      currency: patch.currency ?? current.currency,
      createdBy: current.createdBy,
    }).origin;
  }
  let nextShares: Share[] | undefined;
  if (customShares !== undefined || shareAmounts !== undefined) {
    if (customShares !== undefined && shareAmounts !== undefined) {
      throw invalidField(
        "shareAmounts",
        "Give either shares or share amounts, not both",
      );
    }
    if ((splitMode ?? current.splitMode) !== "custom") {
      throw customShares !== undefined
        ? invalidField("shares", "Shares are only allowed for a custom split")
        : invalidField(
            "shareAmounts",
            "Share amounts are only allowed for a custom split",
          );
    }
    nextShares = resolveSplit(
      ctx,
      "custom",
      {
        shares: customShares,
        shareAmounts,
        participantIds,
        outsideParticipantIds,
      },
      nextAmount,
      roster,
      keep,
    );
  } else if (
    participantIds !== undefined ||
    outsideParticipantIds !== undefined
  ) {
    if ((splitMode ?? current.splitMode) !== "equal") {
      throw invalidField(
        participantIds !== undefined
          ? "participantIds"
          : "outsideParticipantIds",
        "Participants are only allowed for an equal split",
      );
    }
    nextShares = resolveSplit(
      ctx,
      "equal",
      { participantIds, outsideParticipantIds },
      nextAmount,
      roster,
      keep,
    );
  } else if (splitMode !== undefined) {
    if (splitMode === "custom") {
      if (current.splitMode !== "custom") {
        throw invalidField(
          "shares",
          "Shares or share amounts are required for a custom split",
        );
      }
    } else {
      nextShares = resolveSplit(ctx, splitMode, {}, nextAmount, roster, keep);
    }
  }

  // Who paid. A request that names payers replaces them; an amount that changes in size takes the payers of an entry with
  // several along in proportion. `paidByUserId` as the entry shows it is no change for an entry with payer rows: a client
  // that sends back what it read must not turn 60/40 into one payer (send `payers` with one row for that).
  const currentPayers: Payer[] = current.payers.map((p) => ({
    userId: p.userId,
    ...(p.outside ? { outside: true as const } : {}),
    amountMinor: Math.abs(p.amountMinor),
  }));
  const echoesPayer =
    paidByUserId !== undefined &&
    paidByUserId !== null &&
    payersPatch === undefined &&
    paidByParticipantId === undefined &&
    hasPayerRows(currentPayers) &&
    paidByUserId === current.paidByUserId;
  let nextPayers = resolvePayers(
    roster,
    echoesPayer
      ? { paidByUserId: undefined }
      : { paidByUserId, paidByParticipantId, payers: payersPatch },
    nextAmount,
    keep,
  );
  if (
    nextPayers === undefined &&
    Math.abs(nextAmount) !== Math.abs(current.amountMinor) &&
    hasPayerRows(currentPayers)
  ) {
    nextPayers = scalePayers(currentPayers, Math.abs(nextAmount));
  }
  const paid = nextPayers === undefined ? undefined : storedPayers(nextPayers);

  // Moving an entry into another book: everybody on it has to be a person of that book.
  if (moved) {
    const people = [
      ...(nextShares ?? current.shares).map((s) => s.userId),
      ...(nextPayers ?? currentPayers).map((p) => p.userId),
    ];
    const outsideIds = new Set([
      ...(nextShares ?? current.shares)
        .filter((s) => s.outside)
        .map((s) => s.userId),
      ...(nextPayers ?? currentPayers)
        .filter((p) => p.outside)
        .map((p) => p.userId),
    ]);
    const unfit = people.some((id) => {
      const person = roster.all.get(id);
      return !person || person.outside !== outsideIds.has(id);
    });
    if (unfit) {
      throw invalidFieldWith(
        "bookId",
        "The entry names people who are not part of that cost book",
        { code: "book_people", entryCount: 1 },
      );
    }
    // A group book has no ownership split: an entry that keeps one is refused (a request that sets another split in the
    // same PATCH is fine; naming `ownership` itself was refused above, on `splitMode`).
    if (roster.group && (splitMode ?? current.splitMode) === "ownership") {
      throw bookSplitRefusal(1);
    }
  }

  // The frozen conversion: a request that names one sets it (or, with null, removes it); otherwise it stays while the
  // amount and the currency stay, converts a changed amount again at its own rate and goes with a change of currency.
  let nextConversion = resolveConversion(
    { exchangeRate, convertedAmountMinor },
    nextAmount,
    nextCurrency,
    household,
  );
  if (nextConversion === undefined) {
    const carried = carryConversion(
      {
        amountMinor: current.amountMinor,
        currency: current.currency,
        conversion: conversionOfRow(current),
      },
      { amountMinor: nextAmount, currency: nextCurrency },
      household,
    );
    if (carried === "unconvertible") {
      throw invalidField(
        "amountMinor",
        "At the entry's exchange rate this amount converts to zero or too much: send exchangeRate or convertedAmountMinor",
      );
    }
    nextConversion = carried;
  }
  // Exact parts stand for one amount: once its size changes they no longer add up, so they go and the frozen basis
  // points split the new amount (the same amount again, or with the other sign, keeps them).
  const dropAmounts =
    nextShares === undefined &&
    Math.abs(nextAmount) !== Math.abs(current.amountMinor);

  const categoryChanged =
    patch.category !== undefined && patch.category !== current.category;
  const defaultExpense =
    categoryChanged &&
    patch.countsAsExpense === undefined &&
    current.countsAsExpense ===
      COST_CATEGORY_COUNTS_AS_EXPENSE[current.category]
      ? COST_CATEGORY_COUNTS_AS_EXPENSE[patch.category as CostCategory]
      : undefined;

  const linkAffected =
    current.providerConnectionId !== null &&
    ((patch.title !== undefined && patch.title !== current.title) ||
      (patch.assetId !== undefined && patch.assetId !== current.assetId));

  const set = {
    ...fields,
    ...(resetDeductible ? { deductible: "unknown" as const } : {}),
    ...(amountMinor === undefined ? {} : { amountMinor: minor(amountMinor) }),
    ...(paid === undefined ? {} : { paidByUserId: paid.paidByUserId }),
    ...(nextConversion === undefined ? {} : conversionColumns(nextConversion)),
    // Naming the mode even when it stays keeps the update from being empty when only the shares change.
    ...(splitMode === undefined
      ? nextShares
        ? { splitMode: current.splitMode }
        : {}
      : { splitMode }),
    ...(defaultExpense === undefined
      ? {}
      : { countsAsExpense: defaultExpense }),
    ...(linkAffected ? { linkSyncedAt: null } : {}),
    ...(tied
      ? {
          providerConnectionId: tied.connectionId,
          providerRef: tied.ref,
          providerUrl: tied.url,
          providerLinkId: null,
          linkSyncedAt: null,
        }
      : {}),
  };
  try {
    ctx.db.transaction((tx) => {
      // A change of the tags alone still counts as a change of the entry.
      tx.update(costEntries)
        .set(
          Object.keys(set).length === 0
            ? { updatedAt: new Date(ctx.now) }
            : set,
        )
        .where(eq(costEntries.id, id))
        .run();
      if (nextShares) writeShares(tx as unknown as DB, id, nextShares);
      if (paid) writePayers(tx as unknown as DB, id, paid.rows);
      if (dropAmounts) {
        tx.update(costEntryShares)
          .set({ shareMinor: null })
          .where(
            and(
              eq(costEntryShares.entryId, id),
              isNotNull(costEntryShares.shareMinor),
            ),
          )
          .run();
      }
      if (tagIds) writeEntryTags(tx as unknown as DB, id, tagIds);
      if (tied && financeSuggestionId) {
        tieSuggestion({ db: tx as unknown as DB }, financeSuggestionId, id);
      }
    });
  } catch (err) {
    if (tied && isUniqueViolation(err)) {
      throw costConflict(
        "suggestion_decided",
        "This item of the finance provider is already booked",
      );
    }
    throw err;
  }
  if (tied) {
    emitEvent("financeLinksPending", { ctx, connectionId: tied.connectionId });
  }
  if (linkAffected && current.providerConnectionId) {
    emitEvent("financeLinksPending", {
      ctx,
      connectionId: current.providerConnectionId,
    });
  }
  return getCost(ctx, id);
}

/**
 * Removes the entry with its shares, comments and attachments; a back-link in the provider is queued
 * for removal. An entry a fuel log entry booked goes with that entry: 409 `conflict` with
 * `details.fuelLogId` while it exists (the fuel log entry lets go of its cost entry before it
 * deletes it).
 */
export function deleteCost(ctx: ServiceContext, id: string): void {
  const current = getCost(ctx, id);
  if (current.fuelLogId !== null) {
    throw conflict(
      "This cost entry was booked by a fuel log entry; delete the fuel log entry instead",
      { fuelLogId: current.fuelLogId },
    );
  }
  ctx.db.transaction((tx) => {
    if (current.providerConnectionId && current.providerLinkId) {
      tx.insert(costLinkRemovals)
        .values({
          connectionId: current.providerConnectionId,
          linkId: current.providerLinkId,
        })
        .run();
    }
    tx.delete(costEntries).where(eq(costEntries.id, id)).run();
    emitEvent("costEntryDeleted", {
      ctx: { db: tx as unknown as DB, now: ctx.now },
      costId: id,
    });
  });
  removeOwnedAttachments(ctx, "cost", id);
  if (current.providerConnectionId && current.providerLinkId) {
    emitEvent("financeLinksPending", {
      ctx,
      connectionId: current.providerConnectionId,
    });
  }
}

/** How many entries, in any book and year, a person still has to review. */
export function countReviewNeeded(ctx: Db): number {
  return (
    ctx.db
      .select({ n: count() })
      .from(costEntries)
      .where(eq(costEntries.reviewNeeded, true))
      .get()?.n ?? 0
  );
}

/**
 * Asks for a look at these entries (those that exist): the flag is set, and who reviewed them before and when is
 * forgotten. Entries are booked from a receipt somebody else read, so a person confirms them once.
 */
export function flagForReview(ctx: Db, ids: readonly string[]): void {
  if (ids.length === 0) return;
  ctx.db
    .update(costEntries)
    .set({ reviewNeeded: true, reviewedAt: null, reviewedByUserId: null })
    .where(inArray(costEntries.id, [...ids]))
    .run();
}

/**
 * Marks an entry as reviewed by `userId` now. Reviewing an entry nobody has to review changes nothing (and keeps who
 * reviewed it first), so a double click or a retry is harmless.
 */
export function reviewCost(
  ctx: ServiceContext,
  id: string,
  userId: string,
): CostRecord {
  const current = getCost(ctx, id);
  if (!current.reviewNeeded) return current;
  ctx.db
    .update(costEntries)
    .set({
      reviewNeeded: false,
      reviewedAt: new Date(ctx.now),
      reviewedByUserId: userId,
    })
    .where(and(eq(costEntries.id, id), eq(costEntries.reviewNeeded, true)))
    .run();
  return getCost(ctx, id);
}
