import { sql, type AnyColumn } from "drizzle-orm";

/**
 * What the booked costs of a defect or service log entry add up to, as
 * correlated subqueries for a select list (no join, no grouping): the sum of
 * the entries in the household currency (an entry in another currency by the conversion frozen with it, left out
 * without one) and their number. Refunds net off. An entry of a group book (people outside the household) is the
 * household's only for the parts its members bear, which needs the shares: it is left out of the sum here, and `count`
 * counts every entry as before.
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

export interface CostsOf {
  totalMinor: number;
  count: number;
}
