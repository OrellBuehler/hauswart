import { MAX_COST_MINOR } from "#lib/api/schemas/costs.ts";
import type { ExchangeRates } from "#lib/api/schemas/costs.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  amountInput,
  exponentOf,
  moneyText,
  readAmount,
  validCurrency,
} from "./amount-text";
import {
  convertBetween,
  impliedRateBetween,
  isExchangeRate,
  RATE_FRACTION_DIGITS,
  RATE_INTEGER_DIGITS,
} from "./exchange";

/*
 * The two fields of an amount in another currency: the rate and what the bank charged in the household currency. Either is
 * typed and the other follows; whichever was typed last is what the request sends (`exchangeRate` or
 * `convertedAmountMinor`). Both empty means no conversion: the entry then does not count in the sums and the balances. All
 * arithmetic is exact (`exchange.ts`), so what the form shows is what the server freezes.
 */

export type ExchangeBy = "rate" | "converted";

export type ExchangeDraft = {
  /** The rate as typed or prefilled: household units per 1 unit of the entry's currency. A comma is read as the point. */
  rate: string;
  /** The converted amount as typed (household currency). */
  converted: string;
  /** Which of the two the person typed last; "" for neither (the conversion an entry has as stored). */
  by: ExchangeBy | "";
};

export const emptyExchange = (): ExchangeDraft => ({
  rate: "",
  converted: "",
  by: "",
});

export type ExchangeContext = {
  /** The signed amount as typed; undefined while it is unreadable. */
  amountMinor: number | undefined;
  currency: string;
  /** The household currency. */
  household: string;
};

/** What a request carries for a conversion. */
export type ExchangeRequest =
  { exchangeRate: string } | { convertedAmountMinor: number };

export type ExchangeView = {
  /** The conversion is for this entry at all: a valid currency other than the household's. */
  applies: boolean;
  /** The fields as shown. */
  rate: string;
  converted: string;
  /** What the amount comes to in the household currency, in minor units (magnitude); null while it is not known. */
  convertedMinor: number | null;
  /** The conversion to send; null for none (nothing typed, or what is typed is wrong: `errors` says). */
  request: ExchangeRequest | null;
  /** Nothing is typed: the entry will not count. */
  empty: boolean;
  /** Field errors, keyed like the server's (`exchangeRate`, `convertedAmountMinor`). */
  errors: { exchangeRate?: string; convertedAmountMinor?: string };
};

/** The rate text as the rules read it: "0,9432" and "0.9432." are "0.9432", ".94" is "0.94". */
export function normalizeRate(text: string): string {
  const trimmed = text.trim().replace(/\s/g, "").replace(",", ".");
  const noDangling = trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
  return noDangling.startsWith(".") ? `0${noDangling}` : noDangling;
}

function rateError(): string {
  return m.cost_exchange_rate_invalid({
    before: RATE_INTEGER_DIGITS,
    after: RATE_FRACTION_DIGITS,
  });
}

/** Whether the entry's currency calls for a conversion: a valid code that is not the household's. */
export function needsExchange(currency: string, household: string): boolean {
  return validCurrency(currency) && currency !== household;
}

const NOT_APPLICABLE: ExchangeView = {
  applies: false,
  rate: "",
  converted: "",
  convertedMinor: null,
  request: null,
  empty: true,
  errors: {},
};

/** The fields and the request for the draft as it stands. */
export function exchangeView(
  draft: ExchangeDraft,
  ctx: ExchangeContext,
): ExchangeView {
  if (!needsExchange(ctx.currency, ctx.household)) return NOT_APPLICABLE;
  const amount = ctx.amountMinor;
  const known = amount !== undefined && amount !== 0;
  const base = { applies: true as const };

  if (draft.by === "converted") {
    const text = draft.converted;
    if (text.trim() === "") {
      return {
        ...base,
        rate: "",
        converted: text,
        convertedMinor: null,
        request: null,
        empty: true,
        errors: {},
      };
    }
    const value = readAmount(text, ctx.household);
    if (value === null) {
      return {
        ...base,
        rate: "",
        converted: text,
        convertedMinor: null,
        request: null,
        empty: false,
        errors: {
          convertedAmountMinor: m.cost_amount_invalid({
            decimals: exponentOf(ctx.household),
          }),
        },
      };
    }
    if (value <= 0) {
      return {
        ...base,
        rate: "",
        converted: text,
        convertedMinor: null,
        request: null,
        empty: false,
        errors: { convertedAmountMinor: m.cost_exchange_converted_positive() },
      };
    }
    if (value > MAX_COST_MINOR) {
      return {
        ...base,
        rate: "",
        converted: text,
        convertedMinor: null,
        request: null,
        empty: false,
        errors: {
          convertedAmountMinor: m.cost_amount_too_large({
            max: moneyText(MAX_COST_MINOR, ctx.household),
          }),
        },
      };
    }
    return {
      ...base,
      rate: known
        ? impliedRateBetween(
            amount as number,
            value,
            ctx.currency,
            ctx.household,
          )
        : "",
      converted: text,
      convertedMinor: value,
      request: { convertedAmountMinor: value },
      empty: false,
      errors: {},
    };
  }

  // The rate is the one typed (or stored): the converted amount follows from it.
  const text = draft.rate;
  const rate = normalizeRate(text);
  if (rate === "") {
    return {
      ...base,
      rate: text,
      converted: "",
      convertedMinor: null,
      request: null,
      empty: true,
      errors: {},
    };
  }
  if (!isExchangeRate(rate)) {
    return {
      ...base,
      rate: text,
      converted: "",
      convertedMinor: null,
      request: null,
      empty: false,
      errors: { exchangeRate: rateError() },
    };
  }
  if (!known) {
    return {
      ...base,
      rate: text,
      converted: "",
      convertedMinor: null,
      request: { exchangeRate: rate },
      empty: false,
      errors: {},
    };
  }
  const converted = convertBetween(
    Math.abs(amount as number),
    rate,
    ctx.currency,
    ctx.household,
    MAX_COST_MINOR,
  );
  if (converted === null) {
    return {
      ...base,
      rate: text,
      converted: "",
      convertedMinor: null,
      request: null,
      empty: false,
      errors: {
        exchangeRate: m.cost_exchange_result_unusable({
          currency: ctx.household,
        }),
      },
    };
  }
  return {
    ...base,
    rate: text,
    converted: amountInput(converted, ctx.household),
    convertedMinor: converted,
    request: { exchangeRate: rate },
    empty: false,
    errors: {},
  };
}

/** The draft after the person typed the rate: the converted amount follows. */
export function withRate(text: string): ExchangeDraft {
  return { rate: text, converted: "", by: "rate" };
}

/** The draft after the person typed the converted amount: the rate follows. */
export function withConverted(text: string): ExchangeDraft {
  return { rate: "", converted: text, by: "converted" };
}

/** The rate the household used last for `currency` (`GET /costs/exchange-rates`), or undefined. */
export function lastRate(
  rates: Pick<ExchangeRates, "items"> | null | undefined,
  currency: string,
): { rate: string; date: string } | undefined {
  return rates?.items.find((item) => item.currency === currency);
}

/**
 * The draft for a currency other than the household's: the rate used last for it, as if typed (so it is sent, unless the
 * person clears it); empty when the household never converted that currency.
 */
export function prefilledExchange(
  rates: Pick<ExchangeRates, "items"> | null | undefined,
  currency: string,
): ExchangeDraft {
  const last = lastRate(rates, currency);
  return last ? withRate(last.rate) : emptyExchange();
}

/** What an entry or a payment has stored, as the draft that shows it. */
export function storedExchange(
  stored: {
    exchangeRate?: string | null | undefined;
    convertedAmountMinor?: number | null | undefined;
  },
  household: string,
): ExchangeDraft {
  if (!stored.exchangeRate) return emptyExchange();
  return {
    rate: stored.exchangeRate,
    converted:
      stored.convertedAmountMinor != null
        ? amountInput(Math.abs(stored.convertedAmountMinor), household)
        : "",
    by: "",
  };
}

/** What a conversion the entry has stored looks like to the rules of a change. */
export type StoredExchange = {
  amountMinor: number;
  currency: string;
  exchangeRate?: string | null | undefined;
  convertedAmountMinor?: number | null | undefined;
};

/** The conversion of a new entry or payment: what is typed, when it can be sent. */
export function exchangeCreate(
  draft: ExchangeDraft,
  ctx: ExchangeContext,
): ExchangeRequest | undefined {
  return exchangeView(draft, ctx).request ?? undefined;
}

/**
 * The conversion of a change: nothing while it is as stored, `{exchangeRate: null}` when the person cleared it, else what
 * is typed. An untouched conversion goes unsent: the server keeps it for the same amount and currency and converts a
 * changed amount again at the stored rate. Another currency drops it, so a conversion typed or prefilled for the new one is
 * sent.
 */
export function exchangeUpdate(
  draft: ExchangeDraft,
  ctx: ExchangeContext,
  stored: StoredExchange,
): ExchangeRequest | { exchangeRate: null } | undefined {
  const view = exchangeView(draft, ctx);
  if (!view.applies) return undefined;
  const currencyChanged = ctx.currency !== stored.currency;
  const had = Boolean(stored.exchangeRate);
  if (!view.request) {
    return had && !currencyChanged ? { exchangeRate: null } : undefined;
  }
  if (draft.by === "" && !currencyChanged) return undefined;
  if (!currencyChanged && had) {
    const same =
      Math.abs(stored.amountMinor) === Math.abs(ctx.amountMinor ?? 0);
    if (
      same &&
      "exchangeRate" in view.request &&
      view.request.exchangeRate === stored.exchangeRate
    ) {
      return undefined;
    }
    if (
      same &&
      "convertedAmountMinor" in view.request &&
      stored.convertedAmountMinor != null &&
      view.request.convertedAmountMinor ===
        Math.abs(stored.convertedAmountMinor)
    ) {
      return undefined;
    }
  }
  return view.request;
}

/**
 * The exchange fields after the currency was changed to `currency`: nothing for the household's own (or a code still being
 * typed), the entry's own conversion when the currency goes back to the one it was stored with, else the rate used last for
 * it (empty when the household never converted it).
 */
export function exchangeForCurrency(input: {
  currency: string;
  household: string;
  rates: Pick<ExchangeRates, "items"> | null | undefined;
  /** What the entry had when it was opened, to come back to. */
  original?: { currency: string; exchange: ExchangeDraft } | undefined;
}): ExchangeDraft {
  if (!needsExchange(input.currency, input.household)) return emptyExchange();
  if (input.original && input.original.currency === input.currency) {
    return input.original.exchange;
  }
  return prefilledExchange(input.rates, input.currency);
}
