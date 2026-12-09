import { MAX_COST_MINOR } from "#lib/api/schemas/costs.ts";
import { currencySchema } from "#lib/api/schemas/household.ts";
import { formatMoney } from "#lib/format-money.ts";
import { currencyExponent, minor, toDecimalString } from "#lib/money.ts";

/*
 * Amounts as people type them into the cost forms: the text of an amount field read into minor units, and back. The
 * custom split (percent, amounts, parts), the several payers and the exchange fields share them, so a text means the same
 * everywhere.
 */

export const validCurrency = (currency: string) =>
  currencySchema.safeParse(currency).success;

/** Decimals of the currency; two while the code is still being typed. */
export function exponentOf(currency: string): number {
  return validCurrency(currency) ? currencyExponent(currency) : 2;
}

/** An amount as text for a message: "CHF 12.50", or "12.50" while the currency code is still being typed. */
export function moneyText(value: number, currency: string): string {
  return validCurrency(currency)
    ? formatMoney(value, currency)
    : toDecimalString(minor(value), 2);
}

/** The text of an amount a person edits: "1234.50". */
export function amountInput(value: number, currency: string): string {
  return toDecimalString(minor(value), exponentOf(currency));
}

/** "12." and "12," are read as typed so far: the whole number. */
export function trimAmount(text: string): string {
  return text.trim().replace(/[.,]$/, "");
}

/**
 * The amount in minor units, or null when the text is not one of this currency. As in the app (`Money.parse`), up to 15
 * digits before the point are read, so a part over the cap is reported as too large rather than unreadable; such a value
 * comes back as one minor unit over `MAX_COST_MINOR`.
 */
export function readAmount(text: string, currency: string): number | null {
  const decimals = exponentOf(currency);
  const match = /^([+-])?(\d+)(?:[.,](\d+))?$/.exec(
    text.trim().replace(/[\s'’]/g, ""),
  );
  if (!match) return null;
  const [, sign, whole = "", fraction = ""] = match;
  if (fraction.length > decimals || whole.length > 15) return null;
  const value =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0");
  const magnitude =
    value > BigInt(MAX_COST_MINOR) ? MAX_COST_MINOR + 1 : Number(value);
  return sign === "-" ? -magnitude : magnitude;
}

/** The size of a signed amount; undefined while it is unknown or zero. */
export function magnitudeOf(
  amountMinor: number | undefined,
): number | undefined {
  if (amountMinor === undefined || amountMinor === 0) return undefined;
  return Math.abs(amountMinor);
}

/** An amount text that bears something but cannot be booked: not an amount, negative or over the cap. */
export function amountUnreadable(text: string, currency: string): boolean {
  const trimmed = trimAmount(text);
  if (trimmed === "") return false;
  const value = readAmount(trimmed, currency);
  return value === null || value < 0 || value > MAX_COST_MINOR;
}

/** One person's amount: a positive magnitude in minor units. */
export type PersonAmount = { userId: string; amountMinor: number };

export type ReadAmounts = {
  /** The people with a positive amount, in the order asked for. */
  items: PersonAmount[];
  totalMinor: number;
  /** A text is not an amount, is negative or too large. */
  invalid: boolean;
  negative: boolean;
  tooLarge: boolean;
};

/** Reads the amount texts of the given people, in that order. Blank and 0 mean "none". */
export function readAmounts(
  texts: Record<string, string>,
  ids: readonly string[],
  currency: string,
): ReadAmounts {
  const items: PersonAmount[] = [];
  let invalid = false;
  let negative = false;
  let tooLarge = false;
  for (const userId of ids) {
    const text = trimAmount(texts[userId] ?? "");
    if (text === "") continue;
    const value = readAmount(text, currency);
    if (value === null) invalid = true;
    else if (value < 0) negative = true;
    else if (value > MAX_COST_MINOR) tooLarge = true;
    else if (value > 0) items.push({ userId, amountMinor: value });
  }
  return {
    items,
    totalMinor: items.reduce((sum, item) => sum + item.amountMinor, 0),
    invalid,
    negative,
    tooLarge,
  };
}
