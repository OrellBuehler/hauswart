import { inArray, isNotNull, sql, type AnyColumn } from "drizzle-orm";
import { costEntries, household, type DB } from "#lib/server/db.ts";
import { groupBookSpend } from "./spend";

/**
 * What the booked costs of a defect or service log entry add up to, as
 * correlated subqueries for a select list (no join, no grouping): the sum of
 * the entries in the household currency (an entry in another currency by the conversion frozen with it, left out
 * without one) and their number, every entry linked to it. Refunds net off.
 *
 * **Group books** (people outside the household): an entry of one is the household's only for the parts its members
 * bear, which takes its shares (a largest-remainder split, in the entry's own currency before it is converted) and cannot
 * be written as a correlated subquery. So `total` here leaves those entries out and `count` still counts them; the
 * reader adds the members' parts with `groupBookCostsOf` (one query for the whole page), or a defect whose only cost is
 * in a group book would show a count and no sum.
 */
export function costsOfSql(
  by: "defect_id" | "service_log_id",
  idColumn: AnyColumn,
) {
  const column = sql.raw(`cost_entries.${by}`);
  const currency = sql`coalesce((select currency from household limit 1), 'CHF')`;
  return {
    total: sql<number>`(select coalesce(sum(case when currency = ${currency} then amount_minor else base_amount_minor end), 0) from cost_entries where ${column} = ${idColumn} and (currency = ${currency} or (base_amount_minor is not null and base_currency = ${currency})) and not exists (select 1 from cost_book_participants where cost_book_participants.book_id = cost_entries.book_id))`,
    count: sql<number>`(select count(*) from cost_entries where ${column} = ${idColumn})`,
  };
}

/**
 * What the household's members bear of the group books' entries linked to a defect (`by` is `defectId`) or a service log
 * entry (`serviceLogId`), keyed by the id of that defect or service log entry, in the household currency (a converted
 * entry by its converted parts, refunds netted, an entry in another currency without a conversion left out). The part to
 * add to `costsOfSql`'s `total`. `ids` narrows it to those; without them every linked entry of a group book is read,
 * which is the cheaper way for a list (the entries of group books are few, an `in` list would grow with the page).
 */
export function groupBookCostsOf(
  db: DB,
  by: "defectId" | "serviceLogId",
  ids?: readonly string[],
): Map<string, number> {
  const out = new Map<string, number>();
  if (ids?.length === 0) return out;
  const currency =
    db.select({ currency: household.currency }).from(household).get()
      ?.currency ?? "CHF";
  const link = costEntries[by];
  const spend = groupBookSpend(
    db,
    currency,
    ids ? inArray(link, [...ids]) : isNotNull(link),
  );
  for (const entry of spend) {
    const id = entry[by];
    if (id !== null) out.set(id, (out.get(id) ?? 0) + entry.spendMinor);
  }
  return out;
}

export interface CostsOf {
  totalMinor: number;
  count: number;
}
