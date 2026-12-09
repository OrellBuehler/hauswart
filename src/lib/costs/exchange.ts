import { currencyExponent } from "#lib/money.ts";

/**
 * Converting an amount of one currency into the household's with a rate the person typed, in exact integer arithmetic
 * (BigInt): no float ever touches money. A rate is a decimal string, "household units per 1 unit of the entry's currency"
 * (`"0.9432"`: 1 EUR is 0.9432 CHF), at most `RATE_INTEGER_DIGITS` digits before the point and `RATE_FRACTION_DIGITS` after.
 * Client-safe: the forms use the same code to preview what the server will freeze.
 */

export const RATE_INTEGER_DIGITS = 6;
export const RATE_FRACTION_DIGITS = 12;

const RATE_PATTERN = new RegExp(
  `^\\d{1,${RATE_INTEGER_DIGITS}}(?:\\.\\d{1,${RATE_FRACTION_DIGITS}})?$`,
);

/** Whether the text is a rate the server accepts: a plain decimal with a point, more than zero, within the digit caps. */
export function isExchangeRate(text: string): boolean {
  return RATE_PATTERN.test(text) && /[1-9]/.test(text);
}

/** The rate as a whole number of its last decimal place and how many places that is: "0.9432" is 9432 at 4. */
function scaled(rate: string): { value: bigint; places: number } {
  const [whole = "0", fraction = ""] = rate.split(".");
  return { value: BigInt(whole + fraction), places: fraction.length };
}

/** `numerator / denominator` rounded half up (both positive). */
function roundedDivision(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator + denominator) / (2n * denominator);
}

/**
 * The amount in the target currency: `|amountMinor| x rate`, shifted by the difference of the two currencies' minor-unit
 * digits, rounded half up (a refund rounds like the expense it reverses), with the amount's sign. Answers null when the
 * text is no rate or the result is zero or past `limit` minor units (the largest an entry may be).
 *
 * `fromExponent` and `toExponent` are the minor-unit digits of the amount's currency and of the target (CHF 2, JPY 0).
 */
export function convertMinor(
  amountMinor: number,
  rate: string,
  fromExponent: number,
  toExponent: number,
  limit: number,
): number | null {
  if (!isExchangeRate(rate) || !Number.isSafeInteger(amountMinor)) return null;
  const { value, places } = scaled(rate);
  const magnitude = BigInt(Math.abs(amountMinor));
  const converted = roundedDivision(
    magnitude * value * 10n ** BigInt(toExponent),
    10n ** BigInt(places + fromExponent),
  );
  if (converted === 0n || converted > BigInt(limit)) return null;
  return amountMinor < 0 ? -Number(converted) : Number(converted);
}

/** The smallest and the largest rate that can be stored. */
export const MIN_RATE = `0.${"0".repeat(RATE_FRACTION_DIGITS - 1)}1`;
export const MAX_RATE = `${"9".repeat(RATE_INTEGER_DIGITS)}.${"9".repeat(RATE_FRACTION_DIGITS)}`;

/**
 * The rate a converted amount implies, for display: `|converted| / |amount|` shifted by the minor-unit digits, rounded
 * half up to `RATE_FRACTION_DIGITS` places and written without trailing zeros ("0.9432", "1.1"). A rate outside what can be
 * stored is pulled to `MIN_RATE` or `MAX_RATE` (nobody exchanges at those; the number only has to stay a rate).
 */
export function impliedRate(
  amountMinor: number,
  convertedMinor: number,
  fromExponent: number,
  toExponent: number,
): string {
  const amount = BigInt(Math.abs(amountMinor));
  const converted = BigInt(Math.abs(convertedMinor));
  if (amount === 0n || converted === 0n) return MIN_RATE;
  const places = BigInt(RATE_FRACTION_DIGITS);
  const rate = roundedDivision(
    converted * 10n ** BigInt(fromExponent) * 10n ** places,
    amount * 10n ** BigInt(toExponent),
  );
  if (rate === 0n) return MIN_RATE;
  const digits = rate.toString().padStart(RATE_FRACTION_DIGITS + 1, "0");
  const whole = digits.slice(0, digits.length - RATE_FRACTION_DIGITS);
  if (whole.length > RATE_INTEGER_DIGITS) return MAX_RATE;
  const fraction = digits
    .slice(digits.length - RATE_FRACTION_DIGITS)
    .replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

/** `convertMinor` for two ISO 4217 codes. */
export function convertBetween(
  amountMinor: number,
  rate: string,
  from: string,
  to: string,
  limit: number,
): number | null {
  return convertMinor(
    amountMinor,
    rate,
    currencyExponent(from),
    currencyExponent(to),
    limit,
  );
}

/** `impliedRate` for two ISO 4217 codes. */
export function impliedRateBetween(
  amountMinor: number,
  convertedMinor: number,
  from: string,
  to: string,
): string {
  return impliedRate(
    amountMinor,
    convertedMinor,
    currencyExponent(from),
    currencyExponent(to),
  );
}

/** An amount that may carry a frozen conversion into the household currency. */
export interface Convertible {
  amountMinor: number;
  currency: string;
  /** What the amount came to in `baseCurrency` when it was booked, signed like the amount; null without a conversion. */
  baseAmountMinor: number | null;
  baseCurrency: string | null;
}

/**
 * What an amount comes to in the household currency: itself when it is in it, its frozen conversion when that is into
 * it, else null (the amount is left out of every household-currency total). A conversion into a currency the household
 * no longer uses (it changed its currency since) does not count either.
 */
export function householdAmount(
  row: Convertible,
  household: string,
): number | null {
  if (row.currency === household) return row.amountMinor;
  if (row.baseAmountMinor !== null && row.baseCurrency === household) {
    return row.baseAmountMinor;
  }
  return null;
}
