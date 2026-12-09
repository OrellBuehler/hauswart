import { and, isNotNull, ne } from "drizzle-orm";
import { costEntries, settlements } from "#lib/server/db.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import type { ServiceContext } from "#lib/server/service.ts";

type Db = Pick<ServiceContext, "db">;

export interface ExchangeRateRecord {
  currency: string;
  rate: string;
  date: string;
}

/**
 * For every currency other than the household's that an entry or a payment was converted from into the household
 * currency, the rate used most recently: by the date of the entry or payment, then by when it was entered, then by id (so
 * the answer is the same on every machine). What a form prefills the rate field with. No external source: only what the
 * household entered itself. A conversion into a currency the household no longer uses is not offered. Sorted by currency.
 */
export function latestExchangeRates(ctx: Db): {
  baseCurrency: string;
  items: ExchangeRateRecord[];
} {
  const { currency: household } = getHousehold(ctx);
  const best = new Map<
    string,
    ExchangeRateRecord & { at: number; id: string }
  >();
  const consider = (row: {
    id: string;
    currency: string;
    exchangeRate: string | null;
    baseCurrency: string | null;
    date: string;
    createdAt: Date;
  }) => {
    if (row.exchangeRate === null || row.baseCurrency !== household) return;
    const at = row.createdAt.getTime();
    const current = best.get(row.currency);
    if (
      current &&
      (current.date > row.date ||
        (current.date === row.date &&
          (current.at > at || (current.at === at && current.id >= row.id))))
    ) {
      return;
    }
    best.set(row.currency, {
      currency: row.currency,
      rate: row.exchangeRate,
      date: row.date,
      at,
      id: row.id,
    });
  };
  for (const row of ctx.db
    .select({
      id: costEntries.id,
      currency: costEntries.currency,
      exchangeRate: costEntries.exchangeRate,
      baseCurrency: costEntries.baseCurrency,
      date: costEntries.date,
      createdAt: costEntries.createdAt,
    })
    .from(costEntries)
    .where(
      and(
        isNotNull(costEntries.exchangeRate),
        ne(costEntries.currency, household),
      ),
    )
    .all()) {
    consider(row);
  }
  for (const row of ctx.db
    .select({
      id: settlements.id,
      currency: settlements.currency,
      exchangeRate: settlements.exchangeRate,
      baseCurrency: settlements.baseCurrency,
      date: settlements.date,
      createdAt: settlements.createdAt,
    })
    .from(settlements)
    .where(
      and(
        isNotNull(settlements.exchangeRate),
        ne(settlements.currency, household),
      ),
    )
    .all()) {
    consider(row);
  }
  return {
    baseCurrency: household,
    items: [...best.values()]
      .sort((a, b) =>
        a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0,
      )
      .map(({ currency, rate, date }) => ({ currency, rate, date })),
  };
}
