import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type {
  CreateCostBookRequest,
  ListCostBooksQuery,
  SetCostBookParticipantsRequest,
  UpdateCostBookRequest,
} from "#lib/api/schemas/cost-books.ts";
import { nameKey } from "#lib/costs/names.ts";
import { costBooks, costRecurrences, type DB } from "#lib/server/db.ts";
import { paginateArray } from "#lib/server/pagination.ts";
import {
  conflict,
  invalidField,
  isUniqueViolation,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { slugify, uniqueSlug } from "#lib/server/slug.ts";
import { applyParticipants } from "./participants";
import {
  bookParticipantRows,
  everybody,
  notInGroupBook,
  participantsByBook,
  type RosterPerson,
} from "./people";

type Db = Pick<ServiceContext, "db">;

export type CostBookRow = typeof costBooks.$inferSelect;

export interface CostBookRecord extends CostBookRow {
  isDefault: boolean;
  /** A book with people of its own (members who take part and people outside the household). */
  group: boolean;
  /** Its people in order, archived ones last; none for an ordinary book. */
  participants: RosterPerson[];
  entryCount: number;
  settlementCount: number;
}

const ordering = [
  asc(sql`${costBooks.archivedAt} is not null`),
  asc(costBooks.sortOrder),
  asc(costBooks.createdAt),
  asc(costBooks.id),
];

/** A book without people of its own: the household's, every member in it (the only kind the default can be). */
const ordinaryBook = notInGroupBook("cost_books.id");

/** The first book that is open and ordinary, by sort order: where the default goes when its book is gone. */
const firstOpenOrdinary = (ctx: Db) =>
  ctx.db
    .select()
    .from(costBooks)
    .where(and(isNull(costBooks.archivedAt), ordinaryBook))
    .orderBy(...ordering)
    .limit(1)
    .get();

/** The book that carries the default flag, if it is open and ordinary (a group book never is the default). */
const flaggedDefault = (ctx: Db) =>
  ctx.db
    .select()
    .from(costBooks)
    .where(
      and(
        eq(costBooks.isDefault, true),
        isNull(costBooks.archivedAt),
        ordinaryBook,
      ),
    )
    .get();

/**
 * The flagged book, else (a database nobody flagged, which the service never leaves behind) the first one that is open and
 * ordinary, by sort order.
 */
const currentDefault = (ctx: Db) =>
  flaggedDefault(ctx) ?? firstOpenOrdinary(ctx);

/**
 * The book an entry goes to when the request names none (also a fuel fill of a vehicle without a book, an accepted finance
 * suggestion, a recurring cost, an import without a book): the one flagged as the default, and **never a group book**: an
 * entry nobody named a book for must not land among people outside the household. Reordering the books does not move it;
 * archiving or deleting it hands the flag to the first book that is still open and ordinary (`ensureDefault`). There is
 * always one, because the last open book without people of its own can be neither archived nor deleted, and the default
 * cannot be given people of its own.
 */
export function defaultCostBook(ctx: Db): CostBookRow {
  const book = currentDefault(ctx);
  if (!book) {
    throw invalidField(
      "bookId",
      "There is no cost book that accepts entries without a book named; create or restore one without people outside the household",
    );
  }
  return book;
}

export function findCostBookRow(ctx: Db, id: string): CostBookRow | undefined {
  return ctx.db.select().from(costBooks).where(eq(costBooks.id, id)).get();
}

/** A book that a query or a path names; a missing one is a 404. */
export function getCostBookRow(ctx: Db, id: string): CostBookRow {
  const book = findCostBookRow(ctx, id);
  if (!book) throw notFound("Cost book");
  return book;
}

/** The id of a book that exists and is not archived, else undefined: what a stored preference may still point at. */
export function openCostBookId(
  ctx: Db,
  id: string | null | undefined,
): string | undefined {
  if (!id) return undefined;
  const book = findCostBookRow(ctx, id);
  return book && book.archivedAt === null ? book.id : undefined;
}

/** The ids of the books that are not archived. */
export function openCostBookIds(ctx: Db): Set<string> {
  return new Set(
    ctx.db
      .select({ id: costBooks.id })
      .from(costBooks)
      .where(isNull(costBooks.archivedAt))
      .all()
      .map((row) => row.id),
  );
}

/** A book a request points at; a missing one is a 400 on the field that named it. */
export function requireCostBook(
  ctx: Db,
  id: string,
  field = "bookId",
): CostBookRow {
  const book = findCostBookRow(ctx, id);
  if (!book) throw invalidField(field, "Cost book does not exist");
  return book;
}

/** A book that takes new entries (not archived), named by a request. */
export function requireOpenCostBook(
  ctx: Db,
  id: string,
  field = "bookId",
): CostBookRow {
  const book = requireCostBook(ctx, id, field);
  if (book.archivedAt !== null) {
    throw invalidField(
      field,
      "This cost book is archived; restore it to book into it",
    );
  }
  return book;
}

/** Qualified by hand: drizzle leaves the table off a column in a select over one table, and `id` would then bind to the subquery's own. */
const entryCountSql = sql<number>`(select count(*) from cost_entries where cost_entries.book_id = cost_books.id)`;
const settlementCountSql = sql<number>`(select count(*) from settlements where settlements.book_id = cost_books.id)`;

function select(ctx: Db) {
  return ctx.db
    .select({
      book: costBooks,
      entryCount: entryCountSql,
      settlementCount: settlementCountSql,
    })
    .from(costBooks);
}

/**
 * The book as the API shows it: `participants` are the book's own people when it has any (a group book), else every
 * household member (`members`), so a client reads one list for every book.
 */
function recordOf(
  row: ReturnType<ReturnType<typeof select>["all"]>[number],
  defaultId: string | undefined,
  own: readonly RosterPerson[],
  members: () => readonly RosterPerson[],
): CostBookRecord {
  return {
    ...row.book,
    isDefault: row.book.id === defaultId,
    group: own.length > 0,
    participants:
      own.length > 0
        ? [...own].sort(
            (a, b) =>
              Number(a.archived) - Number(b.archived) ||
              a.sortOrder - b.sortOrder,
          )
        : [...members()],
    entryCount: Number(row.entryCount),
    settlementCount: Number(row.settlementCount),
  };
}

/** Gives the flag to one book and takes it from every other. */
function makeDefault(db: DB, id: string) {
  db.update(costBooks)
    .set({ isDefault: false })
    .where(eq(costBooks.isDefault, true))
    .run();
  db.update(costBooks)
    .set({ isDefault: true })
    .where(eq(costBooks.id, id))
    .run();
}

/**
 * After a book was archived or deleted: when the flagged book is gone, closed or (data from before the rule) a group book,
 * the first book that is still open and ordinary becomes the default.
 */
function ensureDefault(db: DB) {
  if (flaggedDefault({ db })) return;
  const first = firstOpenOrdinary({ db });
  if (first) makeDefault(db, first.id);
}

export function listCostBooks(
  ctx: Db,
  filter: Pick<ListCostBooksQuery, "includeArchived">,
  page: { cursor?: string; limit: number },
) {
  const rows = select(ctx)
    .where(filter.includeArchived ? undefined : isNull(costBooks.archivedAt))
    .orderBy(...ordering)
    .all();
  const first = currentDefault(ctx)?.id;
  const people = participantsByBook(ctx);
  let everyone: readonly RosterPerson[] | undefined;
  const members = () => (everyone ??= everybody(ctx));
  return paginateArray(
    rows.map((row) =>
      recordOf(row, first, people.get(row.book.id) ?? [], members),
    ),
    page.cursor,
    page.limit,
  );
}

export function findCostBook(ctx: Db, id: string): CostBookRecord | undefined {
  const row = select(ctx).where(eq(costBooks.id, id)).get();
  return row
    ? recordOf(row, currentDefault(ctx)?.id, bookParticipantRows(ctx, id), () =>
        everybody(ctx),
      )
    : undefined;
}

export function getCostBook(ctx: Db, id: string): CostBookRecord {
  const book = findCostBook(ctx, id);
  if (!book) throw notFound("Cost book");
  return book;
}

const slugTaken = (ctx: Db, slug: string) =>
  ctx.db
    .select({ id: costBooks.id })
    .from(costBooks)
    .where(eq(costBooks.slug, slug))
    .get() !== undefined;

/**
 * Names are compared without regard to case by `nameKey`, so "auto" cannot join an "Auto" a picker would show twice, and
 * "übernachtung" cannot join "Übernachtung" (SQLite's `lower()`, and so the unique index, fold ASCII only).
 */
function nameTaken(ctx: Db, name: string, exceptId?: string): boolean {
  const wanted = nameKey(name);
  return ctx.db
    .select({ id: costBooks.id, name: costBooks.name })
    .from(costBooks)
    .all()
    .some((b) => b.id !== exceptId && nameKey(b.name) === wanted);
}

const activeCount = (ctx: Db) =>
  ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(costBooks)
    .where(isNull(costBooks.archivedAt))
    .get()?.n ?? 0;

/** How many books are open and have no people of their own: the ones the default can be. */
const openOrdinaryCount = (ctx: Db) =>
  ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(costBooks)
    .where(and(isNull(costBooks.archivedAt), ordinaryBook))
    .get()?.n ?? 0;

const lastOrdinaryBook = () =>
  conflict(
    "This is the last open cost book without people outside the household, where entries without a book go; create another one first",
    { lastOrdinaryBook: true },
  );

const groupDefault = () =>
  invalidField(
    "isDefault",
    "A cost book with people outside the household cannot be the default: entries without a book would land among them",
  );

export function createCostBook(
  ctx: ServiceContext,
  input: CreateCostBookRequest,
): CostBookRecord {
  if (nameTaken(ctx, input.name)) {
    throw conflict("A cost book with this name already exists");
  }
  const slug =
    input.slug ??
    uniqueSlug(slugify(input.name), (candidate) => slugTaken(ctx, candidate));
  if (input.slug && slugTaken(ctx, slug)) {
    throw conflict("A cost book with this slug already exists");
  }
  const group = (input.participants?.length ?? 0) > 0;
  if (group && (input.participants?.length ?? 0) < 2) {
    throw invalidField(
      "participants",
      "A cost book with its own people needs at least two",
    );
  }
  if (group && input.defaultSplitMode === "ownership") {
    throw invalidField(
      "defaultSplitMode",
      "A cost book with people outside the household has no ownership split: use equal, custom or none",
    );
  }
  if (group && input.isDefault) throw groupDefault();
  if (input.participants?.some((p) => p.participantId !== undefined)) {
    throw invalidField(
      "participants",
      "A new cost book has nobody to point at: name a member by userId and a person outside the household by name",
    );
  }
  const next =
    (ctx.db
      .select({ m: sql<number | null>`max(${costBooks.sortOrder})` })
      .from(costBooks)
      .get()?.m ?? -1) + 1;
  try {
    const id = ctx.db.transaction((tx) => {
      const db = tx as unknown as DB;
      const row = tx
        .insert(costBooks)
        .values({
          name: input.name,
          slug,
          icon: input.icon ?? null,
          defaultSplitMode:
            input.defaultSplitMode ?? (group ? "equal" : "ownership"),
          taxRelevant: input.taxRelevant ?? false,
          sortOrder: input.sortOrder ?? next,
        })
        .returning({ id: costBooks.id })
        .get();
      if (input.isDefault) makeDefault(db, row.id);
      if (group) {
        applyParticipants(
          { db, now: ctx.now },
          row.id,
          input.participants ?? [],
        );
      }
      return row.id;
    });
    return getCostBook(ctx, id);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict("A cost book with this name or slug already exists");
    }
    throw err;
  }
}

/**
 * Changes a book. Archiving closes it to new entries (its entries and payments stay and still count in the balances) and
 * restoring reopens it; the last book that is not archived cannot be archived. Switching `taxRelevant` off keeps what its
 * entries say about their tax class, which then stays out of the tax breakdown. `isDefault: true` makes it the default
 * book in the same step the previous one loses the flag (a group book cannot be the default: 400 on `isDefault`); the
 * default book that gets archived hands the flag to the first book that is still open and ordinary, and it cannot be
 * switched off otherwise (409): name another default instead. The last open book without people of its own cannot be
 * archived (409 `details.lastOrdinaryBook`), since the default has to be one.
 */
export function updateCostBook(
  ctx: ServiceContext,
  id: string,
  patch: UpdateCostBookRequest,
): CostBookRecord {
  const current = getCostBook(ctx, id);
  if (patch.name !== undefined && nameTaken(ctx, patch.name, id)) {
    throw conflict("A cost book with this name already exists");
  }
  if (patch.slug && patch.slug !== current.slug && slugTaken(ctx, patch.slug)) {
    throw conflict("A cost book with this slug already exists");
  }
  if (patch.archived === true && current.archivedAt === null) {
    if (activeCount(ctx) <= 1) {
      throw conflict(
        "This is the last cost book that is not archived; create another one first",
      );
    }
    if (!current.group && openOrdinaryCount(ctx) <= 1) throw lastOrdinaryBook();
  }
  const { archived, isDefault, ...fields } = patch;
  if (fields.defaultSplitMode === "ownership" && current.group) {
    throw invalidField(
      "defaultSplitMode",
      "A cost book with people outside the household has no ownership split: use equal, custom or none",
    );
  }
  const staysArchived = archived ?? current.archivedAt !== null;
  if (isDefault === true && current.group) throw groupDefault();
  if (isDefault === true && staysArchived) {
    throw invalidField(
      "isDefault",
      "An archived cost book cannot be the default; restore it first",
    );
  }
  if (isDefault === false && current.isDefault && !staysArchived) {
    throw conflict(
      "This is the default cost book; make another one the default instead",
    );
  }
  const set = {
    ...fields,
    ...(archived === undefined
      ? {}
      : {
          archivedAt: archived
            ? (current.archivedAt ?? new Date(ctx.now))
            : null,
        }),
  };
  try {
    ctx.db.transaction((tx) => {
      const db = tx as unknown as DB;
      if (Object.keys(set).length > 0) {
        tx.update(costBooks).set(set).where(eq(costBooks.id, id)).run();
      }
      if (isDefault === true) makeDefault(db, id);
      ensureDefault(db);
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict("A cost book with this name or slug already exists");
    }
    throw err;
  }
  return getCostBook(ctx, id);
}

/**
 * Deletes an empty book. One with entries or payments is a 409 that says how many (`details.entryCount`,
 * `details.settlementCount`): archive it instead; so is one that still has recurring costs (`details.recurrenceCount`).
 * The last book that is not archived stays, and so does the last open one without people of its own (409
 * `details.lastOrdinaryBook`). Its budgets go with it.
 */
export function deleteCostBook(ctx: Db, id: string): void {
  const current = getCostBook(ctx, id);
  if (current.entryCount > 0 || current.settlementCount > 0) {
    throw conflict(
      "This cost book still has entries or payments; archive it instead",
      {
        entryCount: current.entryCount,
        settlementCount: current.settlementCount,
      },
    );
  }
  const recurrenceCount =
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(costRecurrences)
      .where(eq(costRecurrences.bookId, id))
      .get()?.n ?? 0;
  if (recurrenceCount > 0) {
    throw conflict(
      "This cost book still has recurring costs; delete them or move them to another book first",
      { recurrenceCount },
    );
  }
  if (current.archivedAt === null && activeCount(ctx) <= 1) {
    throw conflict(
      "This is the last cost book that is not archived; create another one first",
    );
  }
  if (
    current.archivedAt === null &&
    !current.group &&
    openOrdinaryCount(ctx) <= 1
  ) {
    throw lastOrdinaryBook();
  }
  ctx.db.transaction((tx) => {
    tx.delete(costBooks).where(eq(costBooks.id, id)).run();
    ensureDefault(tx as unknown as DB);
  });
}

/**
 * Sets the people of a book (`PUT /cost-books/{id}/participants`): see `setCostBookParticipantsRequestSchema`. A list makes
 * (or keeps) it a group book (at least two people), an empty list makes it an ordinary one again. All in one transaction.
 * The default book cannot be given people of its own (409 `details.isDefault`): make another book the default first.
 */
export function setCostBookParticipants(
  ctx: ServiceContext,
  id: string,
  input: SetCostBookParticipantsRequest,
): CostBookRecord {
  const current = getCostBook(ctx, id);
  // The default book is where an entry without a book goes: people outside the household must not get such entries.
  if (current.isDefault && !current.group && input.participants.length > 0) {
    throw conflict(
      "This is the default cost book, where entries without a book go: make another book the default before giving this one people of its own",
      { isDefault: true },
    );
  }
  ctx.db.transaction((tx) => {
    applyParticipants(
      { db: tx as unknown as DB, now: ctx.now },
      id,
      input.participants,
    );
  });
  return getCostBook(ctx, id);
}
