import { and, eq, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { CostCategory, CostDeductible } from "#lib/api/enums.ts";
import { costEntries, costEntryShares, type DB } from "#lib/server/db.ts";
import type { LedgerEntry } from "./ledger";
import { householdSpend } from "./ledger";
import { inGroupBook } from "./people";
import { shareColumns, sharesByEntry } from "./split";

/** What the columns of an entry or a payment say of its amount and the conversion frozen with it. */
interface PricedColumns {
  amountMinor: AnyColumn;
  currency: AnyColumn;
  baseAmountMinor: AnyColumn;
  baseCurrency: AnyColumn;
}

/**
 * SQL: the row counts in `currency`: it is in that currency, or it was converted into it when it was booked
 * (`base_currency`). The same rule as `householdAmount` (`lib/costs/exchange.ts`) for a `where`.
 */
export const countsIn = (table: PricedColumns, currency: string): SQL =>
  sql`(${table.currency} = ${currency} or (${table.baseAmountMinor} is not null and ${table.baseCurrency} = ${currency}))`;

/** SQL: what the row comes to in `currency` (use with `countsIn`), signed like the amount. */
export const amountIn = (table: PricedColumns, currency: string) =>
  sql<number>`(case when ${table.currency} = ${currency} then ${table.amountMinor} else ${table.baseAmountMinor} end)`;

/** The columns of an entry the ledger and the household's spend are worked out from. */
export interface PricedEntry {
  amountMinor: number;
  currency: string;
  baseAmountMinor: number | null;
  baseCurrency: string | null;
  splitMode: LedgerEntry["splitMode"];
  paidByUserId: string | null;
}

/**
 * The entry as the ledger reads it in the household currency: its own amount when it is in that currency, else its
 * frozen conversion into it; null when it is in another currency and has none (it is left out and counted in
 * `otherCurrencyCount`).
 */
export function ledgerEntryOf(
  entry: PricedEntry,
  household: string,
): LedgerEntry | null {
  const base = {
    amountMinor: entry.amountMinor,
    splitMode: entry.splitMode,
    paidByUserId: entry.paidByUserId,
  };
  if (entry.currency === household) return base;
  if (entry.baseAmountMinor !== null && entry.baseCurrency === household) {
    return { ...base, householdMinor: entry.baseAmountMinor };
  }
  return null;
}

/** A payment as the ledger reads it in the household currency, null when it is in another currency without a conversion. */
export function paymentIn(
  payment: {
    amountMinor: number;
    currency: string;
    baseAmountMinor: number | null;
    baseCurrency: string | null;
  },
  household: string,
): number | null {
  if (payment.currency === household) return payment.amountMinor;
  if (payment.baseAmountMinor !== null && payment.baseCurrency === household) {
    return payment.baseAmountMinor;
  }
  return null;
}

export interface GroupEntrySpend {
  id: string;
  bookId: string;
  date: string;
  category: CostCategory;
  assetId: string | null;
  defectId: string | null;
  serviceLogId: string | null;
  countsAsExpense: boolean;
  deductible: CostDeductible;
  /** What the household's members bear of it in `currency`, signed like the entry; never 0. */
  spendMinor: number;
}

/**
 * The entries of group books (books with people outside the household) in the scope `where`, counted in `currency`, with
 * what the household's members bear of each: people outside it pay their parts themselves, so the household's spend is
 * the sum of the members' parts (`householdSpend`), not the whole amount. Entries the members bear nothing of are left
 * out. The SQL totals of ordinary books leave group books out (`notInGroupBook`) and add these.
 */
export function groupBookSpend(
  db: DB,
  currency: string,
  where?: SQL,
): GroupEntrySpend[] {
  const scope = and(
    inGroupBook("cost_entries.book_id"),
    countsIn(costEntries, currency),
    where,
  );
  const rows = db
    .select({
      id: costEntries.id,
      bookId: costEntries.bookId,
      date: costEntries.date,
      category: costEntries.category,
      assetId: costEntries.assetId,
      defectId: costEntries.defectId,
      serviceLogId: costEntries.serviceLogId,
      countsAsExpense: costEntries.countsAsExpense,
      deductible: costEntries.deductible,
      amountMinor: costEntries.amountMinor,
      currency: costEntries.currency,
      baseAmountMinor: costEntries.baseAmountMinor,
      baseCurrency: costEntries.baseCurrency,
      splitMode: costEntries.splitMode,
      paidByUserId: costEntries.paidByUserId,
    })
    .from(costEntries)
    .where(scope)
    .all();
  if (rows.length === 0) return [];
  const shares = sharesByEntry(
    db
      .select(shareColumns)
      .from(costEntryShares)
      .innerJoin(costEntries, eq(costEntries.id, costEntryShares.entryId))
      .where(scope)
      .all(),
  );
  return rows.flatMap((r) => {
    const entry = ledgerEntryOf(r, currency);
    if (entry === null) return [];
    const spend = householdSpend(entry, shares.get(r.id) ?? [], true);
    return spend === 0
      ? []
      : [
          {
            id: r.id,
            bookId: r.bookId,
            date: r.date,
            category: r.category,
            assetId: r.assetId,
            defectId: r.defectId,
            serviceLogId: r.serviceLogId,
            countsAsExpense: r.countsAsExpense,
            deductible: r.deductible,
            spendMinor: spend,
          },
        ];
  });
}
