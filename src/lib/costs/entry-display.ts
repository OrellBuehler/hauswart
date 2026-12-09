import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { formatMoney } from "#lib/format-money.ts";
import { m } from "#lib/paraglide/messages.js";
import { getLocale } from "#lib/paraglide/runtime.js";
import { payersOf } from "./people";

type Money = Pick<CostEntry, "amountMinor" | "currency">;
type Conversion = Pick<CostEntry, "convertedAmountMinor" | "convertedCurrency">;

/**
 * What an entry in another currency came to in the household currency, from the conversion frozen with it; null for an
 * entry in the household currency and for one without a usable conversion (a conversion into a currency the household no
 * longer uses does not count either, like the server's).
 */
export function conversionOf(
  entry: Money & Conversion,
  household: string,
): { amountMinor: number; currency: string } | null {
  if (entry.currency === household) return null;
  if (
    entry.convertedAmountMinor === null ||
    entry.convertedAmountMinor === undefined ||
    entry.convertedCurrency !== household
  ) {
    return null;
  }
  return { amountMinor: entry.convertedAmountMinor, currency: household };
}

/** Whether the entry is in another currency and has no rate: it counts in no total and no balance. */
export function lacksRate(
  entry: Money & Conversion,
  household: string,
): boolean {
  return (
    entry.currency !== household && conversionOf(entry, household) === null
  );
}

/** "EUR 100.00 · CHF 94.33" for an entry with a conversion, else null. */
export function conversionLine(
  entry: Money & Conversion,
  household: string,
): string | null {
  const converted = conversionOf(entry, household);
  return converted
    ? `${formatMoney(entry.amountMinor, entry.currency)} · ${formatMoney(converted.amountMinor, converted.currency)}`
    : null;
}

/**
 * People with an amount, the biggest part first and by name among equals (in the language of the page): how a person reads
 * who paid or bears what. The API lists them in id order (which settles remainders and means nothing to a reader).
 */
export function byAmount<
  T extends { amountMinor: number; name: string | null },
>(rows: readonly T[], locale: string = getLocale()): T[] {
  return [...rows].sort(
    (a, b) =>
      Math.abs(b.amountMinor) - Math.abs(a.amountMinor) ||
      (a.name ?? "").localeCompare(b.name ?? "", locale),
  );
}

type PayerFields = Pick<
  CostEntry,
  "payers" | "paidByUserId" | "paidByName" | "amountMinor"
>;

/**
 * The payer as one short name: the person who paid all of it ("Carla (extern)" for somebody outside the household), or
 * null when nobody paid or several did (`payerLine` has them).
 */
export function payerSummary(entry: PayerFields): string | null {
  const payers = payersOf(entry);
  if (payers.length !== 1) return null;
  const [only] = payers;
  const name = only.name ?? entry.paidByName ?? m.cost_person_unknown();
  return only.outside ? `${name} (${m.cost_person_outside()})` : name;
}

/** "Anna CHF 60.00, Ben CHF 40.00" for an entry several people paid, else null. */
export function payerLine(
  entry: PayerFields & Pick<CostEntry, "currency">,
): string | null {
  const payers = payersOf(entry);
  if (payers.length < 2) return null;
  return byAmount(payers)
    .map(
      (p) =>
        `${p.name ?? m.cost_person_unknown()} ${formatMoney(p.amountMinor, entry.currency)}`,
    )
    .join(", ");
}
