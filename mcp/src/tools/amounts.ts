import {
  currencyExponent,
  minor,
  parseAmount,
  toDecimalString,
} from "../../../src/lib/money";
import { ToolError } from "../errors";

/** `12.50 CHF`, `-3 CHF`: the amount as a plain decimal in the currency's own precision. */
export const money = (amountMinor: number, currency: string) =>
  `${toDecimalString(minor(amountMinor), currencyExponent(currency))} ${currency}`;

/**
 * A price per unit, given in minor units that need not be whole (184.7 Rappen per litre):
 * `1.847 CHF/l`, one digit more than the currency's own precision.
 */
export const rate = (perUnitMinor: number, currency: string, per: string) => {
  const exponent = currencyExponent(currency);
  return `${(perUnitMinor / 10 ** exponent).toFixed(exponent + 1)} ${currency}/${per}`;
};

/** A decimal amount such as '123.45' in minor units of the currency; a typo is an `invalid_request`. */
export function toMinor(amount: string, currency: string): number {
  try {
    return parseAmount(amount, currencyExponent(currency));
  } catch (err) {
    throw new ToolError(
      "invalid_request",
      err instanceof Error ? err.message : "The amount is not valid",
    );
  }
}
