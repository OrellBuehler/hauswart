import { MAX_COST_MINOR } from "#lib/api/schemas/costs.ts";
import { minor } from "#lib/money.ts";
import { convertBetween, impliedRateBetween } from "#lib/costs/exchange.ts";
import { invalidField } from "#lib/server/service.ts";

/**
 * A frozen conversion of an amount into the household currency: what it came to (`baseAmountMinor`, signed like the
 * amount), the currency it is in (the household's at the time, `baseCurrency`) and the rate as it was entered or, when the
 * person entered the converted amount, as that amount implies it. Frozen like the shares: a later rate never rewrites it.
 */
export interface Conversion {
  exchangeRate: string;
  baseAmountMinor: number;
  baseCurrency: string;
}

/** The two fields a request may name a conversion with, at most one of them. `null` clears. */
export interface ConversionRequest {
  exchangeRate?: string | null | undefined;
  convertedAmountMinor?: number | null | undefined;
}

/** The columns a conversion is stored in (all null without one). */
export function conversionColumns(conversion: Conversion | null) {
  return {
    exchangeRate: conversion?.exchangeRate ?? null,
    baseAmountMinor: conversion ? minor(conversion.baseAmountMinor) : null,
    baseCurrency: conversion?.baseCurrency ?? null,
  };
}

/** What a stored row says of its conversion. */
export function conversionOfRow(row: {
  exchangeRate: string | null;
  baseAmountMinor: number | null;
  baseCurrency: string | null;
}): Conversion | null {
  return row.exchangeRate !== null &&
    row.baseAmountMinor !== null &&
    row.baseCurrency !== null
    ? {
        exchangeRate: row.exchangeRate,
        baseAmountMinor: row.baseAmountMinor,
        baseCurrency: row.baseCurrency,
      }
    : null;
}

/** Whether the request names anything about the conversion. */
export const namesConversion = (request: ConversionRequest): boolean =>
  request.exchangeRate !== undefined ||
  request.convertedAmountMinor !== undefined;

/**
 * The conversion for `amountMinor` in `currency` that the numbers give, or null when they give none (not a rate, the
 * converted amount rounds to zero or is past the largest an entry may be). Pure: no checks of the request, no throwing.
 */
export function computeConversion(
  request: {
    exchangeRate?: string | undefined;
    convertedAmountMinor?: number | undefined;
  },
  amountMinor: number,
  currency: string,
  household: string,
): Conversion | null {
  const sign = amountMinor < 0 ? -1 : 1;
  if (request.exchangeRate !== undefined) {
    const base = convertBetween(
      amountMinor,
      request.exchangeRate,
      currency,
      household,
      MAX_COST_MINOR,
    );
    return base === null
      ? null
      : {
          exchangeRate: request.exchangeRate,
          baseAmountMinor: base,
          baseCurrency: household,
        };
  }
  const converted = request.convertedAmountMinor;
  if (
    converted === undefined ||
    !Number.isSafeInteger(converted) ||
    converted < 1 ||
    converted > MAX_COST_MINOR
  ) {
    return null;
  }
  return {
    exchangeRate: impliedRateBetween(
      amountMinor,
      converted,
      currency,
      household,
    ),
    baseAmountMinor: sign * converted,
    baseCurrency: household,
  };
}

/**
 * The conversion a request asks for, checked: `undefined` when it names nothing, `null` when it clears the conversion,
 * else the conversion of `amountMinor`. Both fields at once are a 400 on `convertedAmountMinor`; a conversion on an amount
 * in the household currency is a 400 on the field that named it (clearing one that is not there is harmless); a rate that
 * gives a converted amount of zero or beyond the largest an entry may be is a 400 on `exchangeRate`.
 */
export function resolveConversion(
  request: ConversionRequest,
  amountMinor: number,
  currency: string,
  household: string,
): Conversion | null | undefined {
  const { exchangeRate, convertedAmountMinor } = request;
  if (exchangeRate !== undefined && convertedAmountMinor !== undefined) {
    throw invalidField(
      "convertedAmountMinor",
      "Give either exchangeRate or convertedAmountMinor, not both",
    );
  }
  if (exchangeRate === null || convertedAmountMinor === null) return null;
  if (exchangeRate === undefined && convertedAmountMinor === undefined) {
    return undefined;
  }
  const field =
    exchangeRate === undefined ? "convertedAmountMinor" : "exchangeRate";
  if (currency === household) {
    throw invalidField(
      field,
      "The amount is in the household currency and needs no conversion",
    );
  }
  const conversion = computeConversion(
    {
      ...(exchangeRate === undefined ? {} : { exchangeRate }),
      ...(convertedAmountMinor === undefined ? {} : { convertedAmountMinor }),
    },
    amountMinor,
    currency,
    household,
  );
  if (!conversion) {
    throw invalidField(
      field,
      "The converted amount is zero or too large for this amount",
    );
  }
  return conversion;
}

/**
 * What happens to the stored conversion of an amount that changes when the request names no new one. The conversion is
 * frozen, so it stays while the amount stays. A change of the amount's size or sign with the currency unchanged
 * converts the new amount again at the stored rate (`recompute`); a change of currency drops it (the rate was for the old
 * one; and an amount in the household currency needs none); a conversion into a currency the household no longer uses
 * is dropped with any change of the amount. Answers `undefined` when nothing changes.
 */
export function carryConversion(
  current: {
    amountMinor: number;
    currency: string;
    conversion: Conversion | null;
  },
  next: { amountMinor: number; currency: string },
  household: string,
): Conversion | null | undefined | "unconvertible" {
  const { conversion } = current;
  if (conversion === null) return undefined;
  if (next.currency !== current.currency) return null;
  if (next.amountMinor === current.amountMinor) return undefined;
  if (conversion.baseCurrency !== household) return null;
  const again = computeConversion(
    { exchangeRate: conversion.exchangeRate },
    next.amountMinor,
    next.currency,
    household,
  );
  return again ?? "unconvertible";
}
