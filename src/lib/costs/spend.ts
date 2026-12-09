import type { CostEntry } from "#lib/api/schemas/costs.ts";

/**
 * What an entry comes to for the household, in the household currency, or null when it has no amount in it (another
 * currency without a conversion). In a group book only the household's members count what they bear: the part of a
 * person outside the household is not an expense of the household's, and an entry that is not split is the household's
 * alone (the server's `householdSpend`).
 */
export function householdPart(
  entry: Pick<
    CostEntry,
    | "amountMinor"
    | "currency"
    | "convertedAmountMinor"
    | "convertedCurrency"
    | "bearers"
  >,
  household: string,
  group: boolean,
): number | null {
  const own = entry.currency === household;
  // A conversion into a currency the household no longer uses does not count (the server's `householdAmount`).
  const converted =
    entry.convertedCurrency === household
      ? (entry.convertedAmountMinor ?? null)
      : null;
  const whole = own ? entry.amountMinor : converted;
  if (whole === null) return null;
  const bearers = entry.bearers ?? [];
  if (!group || bearers.length === 0) return whole;
  return bearers.reduce(
    (sum, bearer) =>
      bearer.outside
        ? sum
        : sum + (own ? bearer.amountMinor : (bearer.convertedAmountMinor ?? 0)),
    0,
  );
}

/**
 * The expense total of the entries on screen: the ones that count as an expense, an entry in another currency by its
 * frozen conversion, and how many have none and are left out. `group` says whether the entries are of a group book: one
 * answer for all of them (a list of one book) or per entry (the list of every book).
 */
export function expensesShown(
  entries: readonly CostEntry[],
  household: string,
  group: boolean | ((entry: CostEntry) => boolean),
): { totalMinor: number; withoutRate: number } {
  let totalMinor = 0;
  let withoutRate = 0;
  for (const entry of entries) {
    if (!entry.countsAsExpense) continue;
    const part = householdPart(
      entry,
      household,
      typeof group === "function" ? group(entry) : group,
    );
    if (part === null) withoutRate++;
    else totalMinor += part;
  }
  return { totalMinor, withoutRate };
}
