import { MAX_LIFE_YEARS } from "#lib/api/schemas/assets.ts";
import { minorAmountSchema } from "#lib/api/schemas/fields.ts";
import { readMoney } from "#lib/format-money.ts";
import { currencyExponent } from "#lib/money.ts";
import { m } from "#lib/paraglide/messages.js";
import { amountInput } from "./amount-text";

/*
 * What people enter for the cost forecast: the expected cost of a task, how long a device lasts and what a new one costs.
 * The forms of both and the dialog of the forecast page read the fields the same way.
 */

/** The text of a price field; empty without a price. */
export function priceText(
  amountMinor: number | null | undefined,
  currency: string,
): string {
  return amountMinor == null ? "" : amountInput(amountMinor, currency);
}

/** A price field read into minor units; empty is null. */
export function readPrice(
  text: string,
  currency: string,
):
  | { minor: number | null; error?: undefined }
  | { minor?: undefined; error: string } {
  const minor = readMoney(text, currency);
  return minor === undefined ||
    (minor !== null && !minorAmountSchema.safeParse(minor).success)
    ? {
        error: m.cost_amount_invalid({ decimals: currencyExponent(currency) }),
      }
    : { minor };
}

/** What is wrong with a number of years; empty is fine. */
export function lifeYearsError(years: number | undefined): string | undefined {
  if (years === undefined) return undefined;
  if (!Number.isInteger(years)) return m.field_number();
  if (years < 1) return m.field_min({ min: 1 });
  return years > MAX_LIFE_YEARS
    ? m.field_max({ max: MAX_LIFE_YEARS })
    : undefined;
}

/** The hint under the field for the years: what is usual, where the server knows it. */
export function lifeYearsHint(usual: number | null | undefined): string {
  return usual
    ? `${m.asset_expected_life_hint()} ${m.asset_expected_life_usual({ count: usual })}`
    : m.asset_expected_life_hint();
}
