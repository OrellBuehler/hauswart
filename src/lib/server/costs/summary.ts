import { and, eq, inArray, sql } from "drizzle-orm";
import { COST_DEDUCTIBLE, type CostCategory } from "#lib/api/enums.ts";
import type { CostsSummary, DashboardCosts } from "#lib/api/schemas/costs.ts";
import {
  assets,
  costBooks,
  costEntries,
  costEntryPayers,
  costEntryShares,
} from "#lib/server/db.ts";
import { compareIds } from "#lib/money.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { clockAt } from "#lib/server/tasks/evaluator.ts";
import { getCostBookRow } from "./books";
import { hasTag, yearRange } from "./costs";
import { bookEntry, householdSpend, newLedger, personBalances } from "./ledger";
import { payerColumns, payersByEntry } from "./payers";
import { legacyPeople, partiesOf, partyRows, transferRows } from "./parties";
import { groupBookIds, loadRoster, notInGroupBook } from "./people";
import { amountIn, countsIn, groupBookSpend, ledgerEntryOf } from "./spend";
import { shareColumns, sharesByEntry } from "./split";
import { getCostTagRow } from "./tags";

type Db = Pick<ServiceContext, "db">;

export const TOP_ASSETS = 10;
export const DASHBOARD_TOP_CATEGORIES = 3;

export interface Transfer {
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
}

/**
 * The payments that square the balances (balance = paid - share; positive =
 * the others owe this person): the largest debtor pays the largest creditor
 * until nothing is left. Balances of one currency add up to zero.
 */
export function settle(
  balances: readonly { userId: string; balanceMinor: number }[],
): Transfer[] {
  const order = (a: { userId: string; left: number }, b: typeof a) =>
    b.left - a.left || compareIds(a.userId, b.userId);
  const debtors = balances
    .filter((b) => b.balanceMinor < 0)
    .map((b) => ({ userId: b.userId, left: -b.balanceMinor }))
    .sort(order);
  const creditors = balances
    .filter((b) => b.balanceMinor > 0)
    .map((b) => ({ userId: b.userId, left: b.balanceMinor }))
    .sort(order);
  const out: Transfer[] = [];
  let d = 0;
  let c = 0;
  while (d < debtors.length && c < creditors.length) {
    const debtor = debtors[d]!;
    const creditor = creditors[c]!;
    const pay = Math.min(debtor.left, creditor.left);
    out.push({
      fromUserId: debtor.userId,
      toUserId: creditor.userId,
      amountMinor: pay,
    });
    debtor.left -= pay;
    creditor.left -= pay;
    if (debtor.left === 0) d++;
    if (creditor.left === 0) c++;
  }
  return out;
}

interface Tally {
  totalMinor: number;
  count: number;
}

const bump = (map: Map<string, Tally>, key: string, amount: number) => {
  const t = map.get(key) ?? { totalMinor: 0, count: 0 };
  t.totalMinor += amount;
  t.count += 1;
  map.set(key, t);
};

/**
 * The year in numbers. Totals, categories, months, assets and tax classes
 * count entries in the household currency that count as an expense;
 * settlement covers every split entry with a payer (it is about who paid,
 * not about what is an expense). With an `assetId` or a `bookId` only the
 * entries of that asset or book are counted, all of it; a `bookId` that names no book is a 404, and so is a `tagId`
 * that names no tag (with one, only the entries that carry the tag are counted). The tax classes count
 * the entries of books that are tax relevant only, since the class means
 * nothing elsewhere. Recorded payments (settlements) are not part of a year:
 * the running balance with them is `costBalances`.
 */
export function costsSummary(
  ctx: Db,
  year: number,
  filter: { assetId?: string; bookId?: string; tagId?: string } = {},
): CostsSummary {
  const { currency } = getHousehold(ctx);
  if (filter.bookId) getCostBookRow(ctx, filter.bookId);
  if (filter.tagId) getCostTagRow(ctx, filter.tagId);
  const { from, to } = yearRange(year);
  const inYear = and(
    sql`${costEntries.date} >= ${from}`,
    sql`${costEntries.date} <= ${to}`,
    filter.assetId ? eq(costEntries.assetId, filter.assetId) : undefined,
    filter.bookId ? eq(costEntries.bookId, filter.bookId) : undefined,
    filter.tagId ? hasTag(filter.tagId) : undefined,
  );
  const entries = ctx.db
    .select({
      id: costEntries.id,
      bookId: costEntries.bookId,
      date: costEntries.date,
      amountMinor: costEntries.amountMinor,
      currency: costEntries.currency,
      baseAmountMinor: costEntries.baseAmountMinor,
      baseCurrency: costEntries.baseCurrency,
      category: costEntries.category,
      assetId: costEntries.assetId,
      assetName: assets.name,
      countsAsExpense: costEntries.countsAsExpense,
      deductible: costEntries.deductible,
      splitMode: costEntries.splitMode,
      paidByUserId: costEntries.paidByUserId,
      reviewNeeded: costEntries.reviewNeeded,
      taxRelevant: costBooks.taxRelevant,
    })
    .from(costEntries)
    .innerJoin(costBooks, eq(costBooks.id, costEntries.bookId))
    .leftJoin(assets, eq(assets.id, costEntries.assetId))
    .where(inYear)
    .all();
  const shares = sharesByEntry(
    ctx.db
      .select(shareColumns)
      .from(costEntryShares)
      .innerJoin(costEntries, eq(costEntries.id, costEntryShares.entryId))
      .where(inYear)
      .all(),
  );

  const payers = payersByEntry(
    ctx.db
      .select(payerColumns)
      .from(costEntryPayers)
      .innerJoin(costEntries, eq(costEntries.id, costEntryPayers.entryId))
      .where(inYear)
      .all(),
  );
  // The books of a group (people outside the household) have balances of their own: the year of the household leaves
  // them out of who owes whom, but what its members bear of them is part of what the year cost.
  const groups = groupBookIds(ctx);
  const roster = loadRoster(ctx, filter.bookId ?? null);
  const ledger = newLedger();

  const categories = new Map<string, Tally>();
  const months = new Map<string, Tally>();
  const assetTallies = new Map<string, Tally>();
  const assetNames = new Map<string, string>();
  const deductibles = new Map<string, Tally>();
  let expense = 0;
  let equity = 0;
  let otherCurrency = 0;
  let reviewNeeded = 0;

  for (const e of entries) {
    if (e.reviewNeeded) reviewNeeded++;
    const entry = ledgerEntryOf(e, currency);
    if (entry === null) {
      otherCurrency++;
      continue;
    }
    const inGroup = groups.has(e.bookId);
    const spend = householdSpend(entry, shares.get(e.id) ?? [], inGroup);
    // What the household's members bear nothing of is not the household's entry.
    if (!(inGroup && spend === 0)) {
      if (e.countsAsExpense) {
        expense += spend;
        bump(categories, e.category, spend);
        bump(months, e.date.slice(0, 7), spend);
        if (e.taxRelevant) bump(deductibles, e.deductible, spend);
        if (e.assetId) {
          bump(assetTallies, e.assetId, spend);
          assetNames.set(e.assetId, e.assetName ?? "");
        }
      } else {
        equity += spend;
      }
    }
    if (inGroup === roster.group) {
      bookEntry(ledger, entry, shares.get(e.id) ?? [], payers.get(e.id));
    }
  }

  const involved = (id: string) => ledger.paid.has(id) || ledger.share.has(id);
  const rows = personBalances(ledger, partiesOf(roster, involved));
  const peopleRows = legacyPeople(rows).map(
    ({ userId, userName, paidMinor, shareMinor, balanceMinor }) => ({
      userId,
      userName,
      paidMinor,
      shareMinor,
      balanceMinor,
    }),
  );
  const nameOf = new Map(rows.map((p) => [p.userId, p.userName]));
  const transfers = settle(rows);

  return {
    year,
    currency,
    otherCurrencyCount: otherCurrency,
    expenseTotalMinor: expense,
    equityTotalMinor: equity,
    byCategory: [...categories]
      .map(([category, t]) => ({ category: category as CostCategory, ...t }))
      .sort(
        (a, b) =>
          b.totalMinor - a.totalMinor || a.category.localeCompare(b.category),
      ),
    byMonth: Array.from({ length: 12 }, (_, i) => {
      const month = `${String(year).padStart(4, "0")}-${String(i + 1).padStart(2, "0")}`;
      const t = months.get(month);
      return { month, totalMinor: t?.totalMinor ?? 0, count: t?.count ?? 0 };
    }),
    byAsset: [...assetTallies]
      .map(([assetId, t]) => ({
        assetId,
        assetName: assetNames.get(assetId) ?? "",
        totalMinor: t.totalMinor,
        count: t.count,
      }))
      .sort(
        (a, b) =>
          b.totalMinor - a.totalMinor || a.assetName.localeCompare(b.assetName),
      )
      .slice(0, TOP_ASSETS),
    byDeductible: COST_DEDUCTIBLE.flatMap((deductible) => {
      const t = deductibles.get(deductible);
      return t ? [{ deductible, ...t }] : [];
    }),
    people: peopleRows,
    settlement: roster.group
      ? []
      : transfers.map((t) => ({
          fromUserId: t.fromUserId,
          fromName: nameOf.get(t.fromUserId) ?? null,
          toUserId: t.toUserId,
          toName: nameOf.get(t.toUserId) ?? null,
          amountMinor: t.amountMinor,
        })),
    group: roster.group,
    parties: partyRows(rows),
    suggestedTransfers: transferRows(transfers, rows),
    unassignedPayerCount: ledger.unassigned,
    reviewNeededCount: reviewNeeded,
  };
}

/**
 * The dashboard's slice: what this year has cost so far, all books together and per book, with the three largest
 * categories. The same entries as `costsSummary` counts (household currency, counts as an expense, refunds netted off),
 * but only grouped in SQL: no ledger, no shares, no people. Who owes whom is `dashboardBalances`.
 */
export function costsYearToDate(
  ctx: Pick<ServiceContext, "db" | "now">,
): DashboardCosts {
  const year = Number(clockAt(ctx.now).today.slice(0, 4));
  const { currency } = getHousehold(ctx);
  const { from, to } = yearRange(year);
  const inYear = and(
    sql`${costEntries.date} >= ${from}`,
    sql`${costEntries.date} <= ${to}`,
    eq(costEntries.countsAsExpense, true),
  );
  // Entries of ordinary books are summed in SQL; the books of a group add what the household's members bear of them.
  const expense = and(
    inYear,
    countsIn(costEntries, currency),
    notInGroupBook("cost_entries.book_id"),
  );
  const total = sql<number>`sum(${amountIn(costEntries, currency)})`;
  const groupSpend = groupBookSpend(ctx.db, currency, inYear);
  const books = new Map<
    string,
    {
      bookId: string;
      bookName: string;
      taxRelevant: boolean;
      archived: boolean;
      totalMinor: number;
      count: number;
    }
  >();
  for (const b of ctx.db
    .select({
      bookId: costBooks.id,
      bookName: costBooks.name,
      taxRelevant: costBooks.taxRelevant,
      archivedAt: costBooks.archivedAt,
      totalMinor: total,
      count: sql<number>`count(*)`,
    })
    .from(costEntries)
    .innerJoin(costBooks, eq(costBooks.id, costEntries.bookId))
    .where(expense)
    .groupBy(costBooks.id)
    .all()) {
    books.set(b.bookId, {
      bookId: b.bookId,
      bookName: b.bookName,
      taxRelevant: b.taxRelevant,
      archived: b.archivedAt !== null,
      totalMinor: Number(b.totalMinor),
      count: Number(b.count),
    });
  }
  if (groupSpend.length > 0) {
    const groupBooks = ctx.db
      .select({
        id: costBooks.id,
        name: costBooks.name,
        taxRelevant: costBooks.taxRelevant,
        archivedAt: costBooks.archivedAt,
      })
      .from(costBooks)
      .where(
        inArray(costBooks.id, [...new Set(groupSpend.map((g) => g.bookId))]),
      )
      .all();
    for (const g of groupSpend) {
      const book = groupBooks.find((b) => b.id === g.bookId);
      if (!book) continue;
      const tally = books.get(book.id) ?? {
        bookId: book.id,
        bookName: book.name,
        taxRelevant: book.taxRelevant,
        archived: book.archivedAt !== null,
        totalMinor: 0,
        count: 0,
      };
      tally.totalMinor += g.spendMinor;
      tally.count += 1;
      books.set(book.id, tally);
    }
  }
  const byBook = [...books.values()].sort(
    (a, b) =>
      b.totalMinor - a.totalMinor || a.bookName.localeCompare(b.bookName),
  );
  const categories = new Map<CostCategory, Tally>();
  for (const c of ctx.db
    .select({
      category: costEntries.category,
      totalMinor: total,
      count: sql<number>`count(*)`,
    })
    .from(costEntries)
    .where(expense)
    .groupBy(costEntries.category)
    .all()) {
    categories.set(c.category, {
      totalMinor: Number(c.totalMinor),
      count: Number(c.count),
    });
  }
  for (const g of groupSpend) {
    const tally = categories.get(g.category) ?? { totalMinor: 0, count: 0 };
    tally.totalMinor += g.spendMinor;
    tally.count += 1;
    categories.set(g.category, tally);
  }
  const byCategory = [...categories]
    .map(([category, t]) => ({ category, ...t }))
    .sort(
      (a, b) =>
        b.totalMinor - a.totalMinor || a.category.localeCompare(b.category),
    )
    .slice(0, DASHBOARD_TOP_CATEGORIES);
  return {
    year,
    currency,
    totalMinor: byBook.reduce((sum, b) => sum + b.totalMinor, 0),
    byCategory,
    byBook,
  };
}
