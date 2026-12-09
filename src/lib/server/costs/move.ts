import { and, count, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { ApiError } from "#lib/api/errors.ts";
import type {
  MoveCostsToBookRequest,
  MoveCostsToBookResult,
} from "#lib/api/schemas/costs.ts";
import {
  assets,
  costEntries,
  costEntryPayers,
  costEntryShares,
  type DB,
} from "#lib/server/db.ts";
import {
  invalidField,
  invalidFieldWith,
  type ServiceContext,
} from "#lib/server/service.ts";
import { requireOpenCostBook } from "./books";
import { loadRoster, type Roster } from "./people";
import { payerColumns } from "./payers";
import { shareColumns } from "./split";

/**
 * How many of the entries in `scope` name somebody (as a bearer or a payer) who is not a person of the book `roster`: a
 * member the group book does not have, or a person outside the household of another book (outside people belong to the
 * book they were added to). Such an entry cannot move there.
 */
export function entriesWithOtherPeople(
  db: DB,
  scope: SQL,
  roster: Roster,
): number {
  const people = new Map<string, Set<string>>();
  const add = (
    entryId: string,
    userId: string | null,
    participantId: string | null,
  ) => {
    const outside = participantId !== null;
    const id = (outside ? participantId : userId) as string | null;
    if (id === null) return;
    const person = roster.all.get(id);
    if (person && person.outside === outside) return;
    const set = people.get(entryId) ?? new Set<string>();
    set.add(id);
    people.set(entryId, set);
  };
  for (const r of db
    .select(shareColumns)
    .from(costEntryShares)
    .innerJoin(costEntries, eq(costEntries.id, costEntryShares.entryId))
    .where(scope)
    .all()) {
    add(r.entryId, r.userId, r.participantId);
  }
  for (const r of db
    .select(payerColumns)
    .from(costEntryPayers)
    .innerJoin(costEntries, eq(costEntries.id, costEntryPayers.entryId))
    .where(scope)
    .all()) {
    add(r.entryId, r.userId, r.participantId);
  }
  for (const r of db
    .select({ id: costEntries.id, paidByUserId: costEntries.paidByUserId })
    .from(costEntries)
    .where(scope)
    .all()) {
    add(r.id, r.paidByUserId, null);
  }
  return people.size;
}

/**
 * How many of the entries in `scope` are split by ownership shares, which the book `roster` belongs to cannot have when it
 * is a group book: the people outside the household own nothing of the apartment, so the split weighs nobody (0 for an
 * ordinary book). Such an entry cannot move there until its split is another one.
 */
export function entriesSplitByOwnership(
  db: DB,
  scope: SQL,
  roster: Roster,
): number {
  if (!roster.group) return 0;
  return (
    db
      .select({ n: count() })
      .from(costEntries)
      .where(and(scope, eq(costEntries.splitMode, "ownership")))
      .get()?.n ?? 0
  );
}

/**
 * The 400 on `bookId` for `count` entries split by ownership shares that were to move into a group book, with
 * `details.code` `book_split` and `details.entryCount` so a client can word it ("change the split of 3 entries first").
 */
export function bookSplitRefusal(count: number): ApiError {
  return invalidFieldWith(
    "bookId",
    `${count} of the cost entries are split by ownership shares, which a cost book with people outside the household does not have: give them another split first`,
    { code: "book_split", entryCount: count },
  );
}

/**
 * Moves cost entries into another book, all or nothing: the entries in `ids`, or every entry of the device `assetId`.
 * Only the ledger changes. The split, the payer and the frozen shares stay, so what each person bears stays too; the
 * entry now counts in the other book's summary, balances and CSV. An entry booked by a fuel log entry may move, since
 * the fill owns its amount, currency, date and device only. A book that is not tax relevant has no tax class, so a class
 * other than `unknown` is reset (`deductibleReset`), as a move through `updateCost` does it.
 *
 * Throws a 400 on `bookId` for a book that does not exist or is archived and for one whose people are not those of
 * the entries (an entry that names somebody the target book does not have, see `entriesWithOtherPeople`, `details.code`
 * `book_people`; nothing moves), or, when it is a group book, for entries split by ownership shares (`entriesSplitByOwnership`,
 * `details.code` `book_split`; the people are checked first), on `ids` for an id that does not exist (and nothing moves)
 * and on `assetId` for a device that does not exist.
 *
 * With `dryRun` it does everything except write: the same checks, the same counts, and `years` (the first and last year
 * of the entries that would move), so a person can see what a move of a whole device touches before confirming it.
 */
export function moveCostsToBook(
  ctx: ServiceContext,
  input: MoveCostsToBookRequest,
): MoveCostsToBookResult {
  const book = requireOpenCostBook(ctx, input.bookId);
  const ids = input.ids ? [...new Set(input.ids)] : undefined;
  if (ids === undefined && input.assetId !== undefined) {
    const asset = ctx.db
      .select({ id: assets.id })
      .from(assets)
      .where(eq(assets.id, input.assetId))
      .get();
    if (!asset) throw invalidField("assetId", "Asset does not exist");
  }
  const dryRun = input.dryRun === true;
  const scope: SQL =
    ids !== undefined
      ? inArray(costEntries.id, ids)
      : eq(costEntries.assetId, input.assetId as string);

  return ctx.db.transaction((tx) => {
    const total =
      tx.select({ n: count() }).from(costEntries).where(scope).get()?.n ?? 0;
    if (ids !== undefined && total !== ids.length) {
      throw invalidField(
        "ids",
        `${ids.length - total} of the cost entries do not exist`,
      );
    }
    const elsewhere = and(scope, ne(costEntries.bookId, book.id)) as SQL;
    const moving =
      tx.select({ n: count() }).from(costEntries).where(elsewhere).get()?.n ??
      0;
    let deductibleReset = 0;
    let years: MoveCostsToBookResult["years"] = null;
    if (moving > 0) {
      const roster = loadRoster({ db: tx as unknown as DB }, book.id);
      const foreign = entriesWithOtherPeople(
        tx as unknown as DB,
        elsewhere,
        roster,
      );
      if (foreign > 0) {
        throw invalidFieldWith(
          "bookId",
          `${foreign} of the cost entries name people who are not part of that cost book`,
          { code: "book_people", entryCount: foreign },
        );
      }
      const owned = entriesSplitByOwnership(
        tx as unknown as DB,
        elsewhere,
        roster,
      );
      if (owned > 0) throw bookSplitRefusal(owned);
      const span = tx
        .select({
          first: sql<string>`min(substr(${costEntries.date}, 1, 4))`,
          last: sql<string>`max(substr(${costEntries.date}, 1, 4))`,
        })
        .from(costEntries)
        .where(elsewhere)
        .get();
      if (span) years = { from: Number(span.first), to: Number(span.last) };
      if (!book.taxRelevant) {
        const classified = and(
          elsewhere,
          ne(costEntries.deductible, "unknown"),
        ) as SQL;
        deductibleReset =
          tx.select({ n: count() }).from(costEntries).where(classified).get()
            ?.n ?? 0;
        if (deductibleReset > 0 && !dryRun) {
          tx.update(costEntries)
            .set({ deductible: "unknown" })
            .where(classified)
            .run();
        }
      }
      if (!dryRun) {
        tx.update(costEntries).set({ bookId: book.id }).where(elsewhere).run();
      }
    }
    return {
      bookId: book.id,
      moved: moving,
      unchanged: total - moving,
      deductibleReset,
      dryRun,
      years,
    };
  });
}
