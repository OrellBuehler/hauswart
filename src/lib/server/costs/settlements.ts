import {
  and,
  desc,
  eq,
  lt,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { ApiError } from "#lib/api/errors.ts";
import type {
  CreateSettlementRequest,
  ListSettlementsQuery,
  UpdateSettlementRequest,
} from "#lib/api/schemas/settlements.ts";
import {
  mayRecordPayment,
  type PaymentCaller,
} from "#lib/costs/settlement-rights.ts";
import { minor } from "#lib/money.ts";
import {
  costBookParticipants,
  costBooks,
  settlements,
  users,
} from "#lib/server/db.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import { decodeCursor, pageOf } from "#lib/server/pagination.ts";
import {
  invalidField,
  isUniqueViolation,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { clockAt } from "#lib/server/tasks/evaluator.ts";
import { getCostBookRow, requireCostBook } from "./books";
import { costConflict } from "./conflicts";
import {
  carryConversion,
  conversionColumns,
  conversionOfRow,
  resolveConversion,
} from "./conversion";
import { yearRange } from "./costs";
import {
  columnsOf,
  loadRoster,
  notInGroupBook,
  requirePerson,
  type PersonRef,
} from "./people";

type Db = Pick<ServiceContext, "db">;

export type SettlementRow = typeof settlements.$inferSelect;

export interface SettlementRecord extends SettlementRow {
  bookName: string | null;
  /** Who handed the money over: a member's user id or an outside person's participant id (`fromOutside`). */
  fromId: string;
  fromOutside: boolean;
  fromName: string | null;
  toId: string;
  toOutside: boolean;
  toName: string | null;
}

/** Who is recording, changing or deleting a payment: the member and the role they hold now. */
export type SettlementCaller = PaymentCaller;

/**
 * Whether `caller` may change this payment as it stands: its receiver, any member when the receiver is outside the
 * household, an administrator (`mayRecordPayment`). It is what `canEdit` says on the wire.
 */
export function canEditSettlement(
  settlement: Pick<SettlementRecord, "toId" | "toOutside">,
  caller: SettlementCaller,
): boolean {
  return mayRecordPayment(caller, {
    id: settlement.toId,
    outside: settlement.toOutside,
  });
}

/** The 403 of a payment somebody else receives; `details.code` is `settlement_receiver_only`. */
function receiverOnly(): ApiError {
  return new ApiError(
    "forbidden",
    "Only the person who receives a payment, or an administrator, may record, change or delete it",
    { details: { code: "settlement_receiver_only" } },
  );
}

function requireReceiver(caller: SettlementCaller, receiver: PersonRef): void {
  if (!mayRecordPayment(caller, receiver)) throw receiverOnly();
}

const from = alias(users, "settlement_from");
const to = alias(users, "settlement_to");
const fromOutsider = alias(costBookParticipants, "settlement_from_outside");
const toOutsider = alias(costBookParticipants, "settlement_to_outside");

const name = (
  user: { displayName: AnyColumn; username: AnyColumn },
  outsider: { name: AnyColumn },
) =>
  sql<
    string | null
  >`coalesce(${user.displayName}, ${user.username}, ${outsider.name})`;

const selectSettlements = (db: Db["db"]) =>
  db
    .select({
      settlement: settlements,
      bookName: costBooks.name,
      fromName: name(from, fromOutsider),
      toName: name(to, toOutsider),
      rowid: sql<number>`${settlements}.rowid`,
    })
    .from(settlements)
    .leftJoin(costBooks, eq(costBooks.id, settlements.bookId))
    .leftJoin(from, eq(from.id, settlements.fromUserId))
    .leftJoin(to, eq(to.id, settlements.toUserId))
    .leftJoin(fromOutsider, eq(fromOutsider.id, settlements.fromParticipantId))
    .leftJoin(toOutsider, eq(toOutsider.id, settlements.toParticipantId));

type Joined = ReturnType<ReturnType<typeof selectSettlements>["all"]>[number];

const recordOf = (j: Joined): SettlementRecord => ({
  ...j.settlement,
  bookName: j.bookName,
  fromId: (j.settlement.fromParticipantId ?? j.settlement.fromUserId) as string,
  fromOutside: j.settlement.fromParticipantId !== null,
  fromName: j.fromName,
  toId: (j.settlement.toParticipantId ?? j.settlement.toUserId) as string,
  toOutside: j.settlement.toParticipantId !== null,
  toName: j.toName,
});

export function findSettlement(
  ctx: Db,
  id: string,
): SettlementRecord | undefined {
  const row = selectSettlements(ctx.db).where(eq(settlements.id, id)).get();
  return row ? recordOf(row) : undefined;
}

export function getSettlement(ctx: Db, id: string): SettlementRecord {
  const settlement = findSettlement(ctx, id);
  if (!settlement) throw notFound("Settlement");
  return settlement;
}

const cursorSchema = z.object({
  d: z.string(),
  t: z.number().int(),
  r: z.number().int(),
});

/**
 * Newest first by date, then by when it was entered; keyset pages on (date, createdAt, rowid). A `bookId` that names no
 * book is a 404 like everywhere else a book is read, never an empty list. Without `bookId` the list is the one that
 * explains the household-wide balance: the payments of group books (people outside the household) are left out, between
 * members too, unless `includeOutside=true` asks for everything; with the `bookId` of a group book its payments between
 * members are listed and those with outside people need `includeOutside=true`.
 */
export function listSettlements(
  ctx: Db,
  filter: Omit<ListSettlementsQuery, "cursor" | "limit">,
  page: { cursor?: string; limit: number },
  viewerId: string,
) {
  const where: SQL[] = [];
  if (filter.bookId) {
    getCostBookRow(ctx, filter.bookId);
    where.push(eq(settlements.bookId, filter.bookId));
  }
  if (filter.year !== undefined) {
    const range = yearRange(filter.year);
    where.push(
      sql`${settlements.date} >= ${range.from}`,
      sql`${settlements.date} <= ${range.to}`,
    );
  }
  if (filter.from) where.push(sql`${settlements.date} >= ${filter.from}`);
  if (filter.to) where.push(sql`${settlements.date} <= ${filter.to}`);
  let outsideAsked = false;
  if (filter.userId) {
    const who = filter.userId === "me" ? viewerId : filter.userId;
    // Asking for the payments of a person outside the household is asking for payments with outside people.
    outsideAsked =
      ctx.db
        .select({ id: costBookParticipants.id })
        .from(costBookParticipants)
        .where(
          and(
            eq(costBookParticipants.id, who),
            sql`${costBookParticipants.name} is not null`,
          ),
        )
        .get() !== undefined;
    where.push(
      or(
        eq(settlements.fromUserId, who),
        eq(settlements.toUserId, who),
        eq(settlements.fromParticipantId, who),
        eq(settlements.toParticipantId, who),
      ) as SQL,
    );
  }
  // The list next to the household's balance, which leaves group books out (`costBalances`): payments with outside people
  // are opt-in, and without a `bookId` so are all the payments of a group book, between members too. A `userId` that is an
  // outside person's id asks for them, unless the request says `includeOutside=false` in so many words; `bookId` names a
  // group book's payments between members, `includeOutside=true` all of them. An app from before group books would
  // otherwise meet an id it does not know, and payments it cannot add to any balance it shows.
  if (!(filter.includeOutside ?? outsideAsked)) {
    where.push(
      sql`${settlements.fromParticipantId} is null and ${settlements.toParticipantId} is null`,
    );
    if (!filter.bookId) where.push(notInGroupBook("settlements.book_id"));
  }
  if (page.cursor) {
    const at = decodeCursor(page.cursor, cursorSchema);
    where.push(
      or(
        lt(settlements.date, at.d),
        and(
          eq(settlements.date, at.d),
          or(
            lt(settlements.createdAt, new Date(at.t)),
            and(
              eq(settlements.createdAt, new Date(at.t)),
              lt(sql`${settlements}.rowid`, at.r),
            ),
          ),
        ),
      ) as SQL,
    );
  }
  const rows = selectSettlements(ctx.db)
    .where(and(...where))
    .orderBy(
      desc(settlements.date),
      desc(settlements.createdAt),
      desc(sql`${settlements}.rowid`),
    )
    .limit(page.limit + 1)
    .all();
  const paged = pageOf(rows, page.limit, (r) => ({
    d: r.settlement.date,
    t: r.settlement.createdAt.getTime(),
    r: r.rowid,
  }));
  return { items: paged.items.map(recordOf), nextCursor: paged.nextCursor };
}

/** A side of a payment as a request names it: a member or a person outside the household. */
interface SideRequest {
  userId?: string | undefined;
  participantId?: string | undefined;
}

const sideRef = (side: SideRequest): PersonRef =>
  side.participantId === undefined
    ? { id: side.userId as string, outside: false }
    : { id: side.participantId, outside: true };

const sideField = (side: "from" | "to", person: PersonRef) =>
  `${side}${person.outside ? "ParticipantId" : "UserId"}`;

type ReceiverRequest = Pick<
  CreateSettlementRequest,
  "toUserId" | "toParticipantId"
>;

const receiverOf = (input: ReceiverRequest): PersonRef =>
  sideRef({ userId: input.toUserId, participantId: input.toParticipantId });

/**
 * Whether `caller` may record the payment a request describes: the rule of `recordSettlement` as a question, for the
 * spreadsheet import, which leaves out the rows the person may not record instead of refusing the file.
 */
export function mayRecordRequest(
  caller: SettlementCaller,
  input: ReceiverRequest,
): boolean {
  return mayRecordPayment(caller, receiverOf(input));
}

/**
 * Checks the two people of a payment against the book it is in: members must exist (and take part, in a group book),
 * outside people must belong to the group book (`bookId`, 400 on it when there is none or it is no group book), the
 * two must differ. People archived in the book may still be paid: closing a trip is settled afterwards. Answers the
 * columns the two sides are stored in.
 */
function checkParties(
  ctx: Db,
  bookId: string | null,
  from: PersonRef,
  to: PersonRef,
) {
  if ((from.outside || to.outside) && bookId === null) {
    throw invalidField(
      "bookId",
      "A payment with a person outside the household needs the cost book of the group",
    );
  }
  const roster = loadRoster(ctx, bookId);
  const keep = new Set([from.id, to.id]);
  const wording = { notAMember: "User does not exist" };
  const a = requirePerson(roster, from, sideField("from", from), wording, keep);
  const b = requirePerson(roster, to, sideField("to", to), wording, keep);
  if (a.id === b.id) {
    throw invalidField(
      sideField("to", to),
      "A payment needs two different people",
    );
  }
  return { from: columnsOf(from), to: columnsOf(to) };
}

/**
 * Records a payment between two people without asking who is recording it: the primitive under `recordSettlement`
 * (`POST /settlements`, which holds the rule of who may) and the one tests, seeds and other services use. It is not a
 * cost: it counts in no expense total, it only moves the balances (`GET /costs/balances`). A payment may name a book, archived or not (closing a trip and paying later is the normal
 * order), or none to settle across all books. A payment in another currency than the household's counts in the balances
 * by the conversion frozen with it (`exchangeRate` or `convertedAmountMinor`), else it is left out of them.
 */
export function createSettlement(
  ctx: ServiceContext,
  input: CreateSettlementRequest,
  createdBy: string | null,
): SettlementRecord {
  if (input.bookId) requireCostBook(ctx, input.bookId);
  const sides = checkParties(
    ctx,
    input.bookId ?? null,
    sideRef({
      userId: input.fromUserId,
      participantId: input.fromParticipantId,
    }),
    sideRef({ userId: input.toUserId, participantId: input.toParticipantId }),
  );
  const household = getHousehold(ctx).currency;
  const currency = input.currency ?? household;
  const conversion =
    resolveConversion(input, input.amountMinor, currency, household) ?? null;
  const id = ctx.db
    .insert(settlements)
    .values({
      bookId: input.bookId ?? null,
      fromUserId: sides.from.userId,
      fromParticipantId: sides.from.participantId,
      toUserId: sides.to.userId,
      toParticipantId: sides.to.participantId,
      amountMinor: minor(input.amountMinor),
      currency,
      ...conversionColumns(conversion),
      date: input.date ?? clockAt(ctx.now).today,
      note: input.note ?? null,
      createdBy,
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: new Date(ctx.now),
    })
    .returning({ id: settlements.id })
    .get().id;
  return getSettlement(ctx, id);
}

/** The payment the person recorded with this key, if any. */
function findByKey(
  ctx: Db,
  createdBy: string,
  key: string,
): SettlementRecord | undefined {
  const row = selectSettlements(ctx.db)
    .where(
      and(
        eq(settlements.createdBy, createdBy),
        eq(settlements.idempotencyKey, key),
      ),
    )
    .get();
  return row ? recordOf(row) : undefined;
}

/**
 * A retry names the same payment: same people, amount, currency and book, and the same conversion as far as the retry names
 * one (date and note do not count).
 */
function sameRequest(
  ctx: Db,
  existing: SettlementRecord,
  input: CreateSettlementRequest,
): boolean {
  return (
    existing.fromId === (input.fromParticipantId ?? input.fromUserId) &&
    existing.toId === (input.toParticipantId ?? input.toUserId) &&
    existing.amountMinor === input.amountMinor &&
    existing.currency === (input.currency ?? getHousehold(ctx).currency) &&
    existing.bookId === (input.bookId ?? null) &&
    (input.exchangeRate === undefined ||
      existing.exchangeRate === input.exchangeRate) &&
    (input.convertedAmountMinor === undefined ||
      existing.baseAmountMinor === input.convertedAmountMinor)
  );
}

/**
 * `POST /settlements`: `createSettlement` for the person `caller`, for a request that may be sent twice. **Only the
 * person who receives a payment records it** (`toUserId` is the caller), any member when the receiver is a person
 * outside the household (`toParticipantId`: nobody else could confirm it), an administrator always; anybody else is a
 * 403 `forbidden` with `details.code` `settlement_receiver_only`, before the key or the rest of the request is looked
 * at. With an `idempotencyKey` the person's earlier payment with that key is returned (`replayed`) and nothing is
 * recorded; the same key for a different payment is a 409. Once the payment is deleted its key is free again. Without
 * a key every call records a payment.
 */
export function recordSettlement(
  ctx: ServiceContext,
  input: CreateSettlementRequest,
  caller: SettlementCaller,
): { settlement: SettlementRecord; replayed: boolean } {
  requireReceiver(caller, receiverOf(input));
  const createdBy = caller.id;
  const key = input.idempotencyKey;
  const replay = () => {
    if (!key) return null;
    const existing = findByKey(ctx, createdBy, key);
    if (!existing) return null;
    if (!sameRequest(ctx, existing, input)) {
      throw costConflict(
        "idempotency_key_reused",
        "This idempotency key was used for another payment",
      );
    }
    return { settlement: existing, replayed: true };
  };
  const first = replay();
  if (first) return first;
  try {
    return {
      settlement: createSettlement(ctx, input, createdBy),
      replayed: false,
    };
  } catch (err) {
    if (key && isUniqueViolation(err)) {
      const raced = replay();
      if (raced) return raced;
    }
    throw err;
  }
}

/**
 * `PATCH /settlements/{id}`. The caller must be allowed to change the payment as it is (`canEditSettlement`) **and** as it
 * would be after the change, so a payment cannot be handed to somebody else's name or taken over: naming another person
 * as the receiver is a 403 unless the caller is an administrator or that person is outside the household. The checks
 * of the people and the book (400) come between the two.
 */
export function updateSettlement(
  ctx: ServiceContext,
  id: string,
  patch: UpdateSettlementRequest,
  caller: SettlementCaller,
): SettlementRecord {
  const current = getSettlement(ctx, id);
  if (!canEditSettlement(current, caller)) throw receiverOnly();
  const {
    amountMinor,
    fromUserId,
    fromParticipantId,
    toUserId,
    toParticipantId,
    exchangeRate,
    convertedAmountMinor,
    ...fields
  } = patch;
  if (patch.bookId) requireCostBook(ctx, patch.bookId);
  const bookId = patch.bookId === undefined ? current.bookId : patch.bookId;
  const named = (side: SideRequest, now: PersonRef): PersonRef =>
    side.userId === undefined && side.participantId === undefined
      ? now
      : sideRef(side);
  const receiver = named(
    { userId: toUserId, participantId: toParticipantId },
    { id: current.toId, outside: current.toOutside },
  );
  const sides = checkParties(
    ctx,
    bookId,
    named(
      { userId: fromUserId, participantId: fromParticipantId },
      { id: current.fromId, outside: current.fromOutside },
    ),
    receiver,
  );
  requireReceiver(caller, receiver);
  const household = getHousehold(ctx).currency;
  const nextAmount = amountMinor ?? current.amountMinor;
  const nextCurrency = patch.currency ?? current.currency;
  let conversion = resolveConversion(
    { exchangeRate, convertedAmountMinor },
    nextAmount,
    nextCurrency,
    household,
  );
  if (conversion === undefined) {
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
        "At the payment's exchange rate this amount converts to zero or too much: send exchangeRate or convertedAmountMinor",
      );
    }
    conversion = carried;
  }
  ctx.db
    .update(settlements)
    .set({
      ...fields,
      fromUserId: sides.from.userId,
      fromParticipantId: sides.from.participantId,
      toUserId: sides.to.userId,
      toParticipantId: sides.to.participantId,
      ...(amountMinor === undefined ? {} : { amountMinor: minor(amountMinor) }),
      ...(conversion === undefined ? {} : conversionColumns(conversion)),
    })
    .where(eq(settlements.id, id))
    .run();
  return getSettlement(ctx, id);
}

/** `DELETE /settlements/{id}`: the same rule as changing it, on the payment as it stands. */
export function deleteSettlement(
  ctx: Db,
  id: string,
  caller: SettlementCaller,
): void {
  if (!canEditSettlement(getSettlement(ctx, id), caller)) throw receiverOnly();
  const removed = ctx.db
    .delete(settlements)
    .where(eq(settlements.id, id))
    .returning({ id: settlements.id })
    .all();
  if (removed.length === 0) throw notFound("Settlement");
}
