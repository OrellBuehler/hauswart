import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { lacksRate } from "#lib/costs/entry-display.ts";

export type CostFlagFields = Pick<
  CostEntry,
  "amountMinor" | "countsAsExpense" | "source" | "reviewNeeded"
> &
  Partial<
    Pick<CostEntry, "currency" | "convertedAmountMinor" | "convertedCurrency">
  >;

/**
 * Whether an entry in another currency has no rate, so it counts in no total and no balance. Only a page that knows the
 * household currency can say so.
 */
export function noRate(
  cost: CostFlagFields,
  household: string | undefined,
): boolean {
  return (
    household !== undefined &&
    cost.currency !== undefined &&
    lacksRate(
      {
        amountMinor: cost.amountMinor,
        currency: cost.currency,
        convertedAmountMinor: cost.convertedAmountMinor ?? null,
        convertedCurrency: cost.convertedCurrency ?? null,
      },
      household,
    )
  );
}

/** Whether an entry carries a badge (review, refund, equity, imported, no rate): rows only make room for the badges when it does. */
export function hasCostFlags(
  cost: CostFlagFields,
  household?: string,
): boolean {
  return (
    cost.reviewNeeded ||
    cost.amountMinor < 0 ||
    !cost.countsAsExpense ||
    cost.source !== "manual" ||
    noRate(cost, household)
  );
}
