import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  emptyExchange,
  exchangeCreate,
  exchangeForCurrency,
  exchangeUpdate,
  exchangeView,
  needsExchange,
  normalizeRate,
  prefilledExchange,
  storedExchange,
  withConverted,
  withRate,
  type ExchangeContext,
} from "./exchange-form";

/*
 * The two fields of an amount in another currency: either is typed and the other follows, and the request carries
 * whichever was typed last. All arithmetic is exact, the same code the server freezes the conversion with.
 */

const ctx = (
  amountMinor: number | undefined,
  currency = "EUR",
  household = "CHF",
): ExchangeContext => ({ amountMinor, currency, household });

describe("normalizeRate", () => {
  it.each([
    ["0.9432", "0.9432"],
    ["0,9432", "0.9432"],
    [" 0,9432 ", "0.9432"],
    [".94", "0.94"],
    ["0.94.", "0.94"],
    ["1", "1"],
    ["", ""],
  ])("%j is %j", (text, expected) => {
    expect(normalizeRate(text)).toBe(expected);
  });
});

describe("needsExchange", () => {
  it.each([
    ["EUR", "CHF", true],
    ["CHF", "CHF", false],
    ["EU", "CHF", false],
    ["", "CHF", false],
    ["eur", "CHF", false],
  ])("%j for %j: %s", (currency, household, expected) => {
    expect(needsExchange(currency, household)).toBe(expected);
  });
});

describe("the view", () => {
  it("does not apply to the household's own currency", () => {
    expect(exchangeView(withRate("0.9"), ctx(10000, "CHF")).applies).toBe(
      false,
    );
    expect(exchangeView(withRate("0.9"), ctx(10000, "CHF")).request).toBeNull();
  });

  it("works out the converted amount from the rate", () => {
    const view = exchangeView(withRate("0,9432"), ctx(10000));
    expect(view.applies).toBe(true);
    expect(view.request).toEqual({ exchangeRate: "0.9432" });
    expect(view.converted).toBe("94.32");
    expect(view.convertedMinor).toBe(9432);
    expect(view.rate).toBe("0,9432");
    expect(view.errors).toEqual({});
  });

  it("works out the rate from the converted amount, with up to twelve places", () => {
    const view = exchangeView(withConverted("94.33"), ctx(10000));
    expect(view.request).toEqual({ convertedAmountMinor: 9433 });
    expect(view.rate).toBe("0.9433");
    expect(view.converted).toBe("94.33");
  });

  it("converts the size of a refund and keeps the sign out of the fields", () => {
    const view = exchangeView(withRate("0.9432"), ctx(-10000));
    expect(view.convertedMinor).toBe(9432);
    expect(view.converted).toBe("94.32");
  });

  it("takes the minor units of both currencies into account (JPY has none)", () => {
    // 10000 JPY at 0.0062 CHF is 62.00 CHF
    expect(
      exchangeView(withRate("0.0062"), ctx(10000, "JPY")).convertedMinor,
    ).toBe(6200);
    // 100.00 CHF at 160 JPY per CHF is 16000 JPY
    expect(
      exchangeView(withRate("160"), ctx(10000, "CHF", "JPY")).convertedMinor,
    ).toBe(16000);
  });

  it("is empty with nothing typed: the entry will not count", () => {
    const view = exchangeView(emptyExchange(), ctx(10000));
    expect(view.empty).toBe(true);
    expect(view.request).toBeNull();
    expect(view.errors).toEqual({});
    expect(exchangeView(withRate("  "), ctx(10000)).empty).toBe(true);
    expect(exchangeView(withConverted(""), ctx(10000)).empty).toBe(true);
  });

  it("keeps a rate that cannot be, with its message, and sends nothing", () => {
    for (const text of ["abc", "0", "0.0000000000001", "1234567", "1.2.3"]) {
      const view = exchangeView(withRate(text), ctx(10000));
      expect(view.request, text).toBeNull();
      expect(view.errors.exchangeRate, text).toBe(
        m.cost_exchange_rate_invalid({ before: 6, after: 12 }),
      );
      expect(view.empty).toBe(false);
    }
  });

  it("refuses a converted amount that is not an amount, zero or negative", () => {
    expect(
      exchangeView(withConverted("x"), ctx(10000)).errors.convertedAmountMinor,
    ).toBe(m.cost_amount_invalid({ decimals: 2 }));
    expect(
      exchangeView(withConverted("0"), ctx(10000)).errors.convertedAmountMinor,
    ).toBe(m.cost_exchange_converted_positive());
    expect(
      exchangeView(withConverted("-5"), ctx(10000)).errors.convertedAmountMinor,
    ).toBe(m.cost_exchange_converted_positive());
  });

  it("refuses a rate that makes the amount nothing", () => {
    const view = exchangeView(withRate("0.000001"), ctx(100));
    expect(view.request).toBeNull();
    expect(view.errors.exchangeRate).toBe(
      m.cost_exchange_result_unusable({ currency: "CHF" }),
    );
  });

  it("still sends the rate while the amount is not known", () => {
    const view = exchangeView(withRate("0.9"), ctx(undefined));
    expect(view.request).toEqual({ exchangeRate: "0.9" });
    expect(view.converted).toBe("");
    expect(view.convertedMinor).toBeNull();
  });

  it("shows the converted amount typed while the amount is not known, and no rate", () => {
    const view = exchangeView(withConverted("94.33"), ctx(undefined));
    expect(view.request).toEqual({ convertedAmountMinor: 9433 });
    expect(view.rate).toBe("");
  });
});

describe("prefilling", () => {
  const rates = {
    items: [
      { currency: "EUR", rate: "0.9432", date: "2026-09-30" },
      { currency: "USD", rate: "0.88", date: "2026-08-01" },
    ],
  };

  it("takes the rate the household used last, as if it was typed, so it is sent", () => {
    const draft = prefilledExchange(rates, "EUR");
    expect(draft).toEqual(withRate("0.9432"));
    expect(exchangeCreate(draft, ctx(10000))).toEqual({
      exchangeRate: "0.9432",
    });
  });

  it("is empty for a currency never converted, and without rates", () => {
    expect(prefilledExchange(rates, "GBP")).toEqual(emptyExchange());
    expect(prefilledExchange(null, "EUR")).toEqual(emptyExchange());
  });

  it("follows the currency: nothing for the household's own, the original when it comes back", () => {
    const original = {
      currency: "USD",
      exchange: storedExchange(
        { exchangeRate: "0.87", convertedAmountMinor: 8700 },
        "CHF",
      ),
    };
    const input = { household: "CHF", rates };
    expect(exchangeForCurrency({ ...input, currency: "CHF" })).toEqual(
      emptyExchange(),
    );
    expect(exchangeForCurrency({ ...input, currency: "EU" })).toEqual(
      emptyExchange(),
    );
    expect(exchangeForCurrency({ ...input, currency: "EUR" })).toEqual(
      withRate("0.9432"),
    );
    expect(
      exchangeForCurrency({ ...input, currency: "USD", original }),
    ).toEqual(original.exchange);
    expect(
      exchangeForCurrency({ ...input, currency: "EUR", original }),
    ).toEqual(withRate("0.9432"));
  });
});

describe("a stored conversion", () => {
  it("shows its rate and amount, and counts as nothing typed", () => {
    const draft = storedExchange(
      { exchangeRate: "0.9432", convertedAmountMinor: -9432 },
      "CHF",
    );
    expect(draft).toEqual({ rate: "0.9432", converted: "94.32", by: "" });
    expect(exchangeView(draft, ctx(-10000)).request).toEqual({
      exchangeRate: "0.9432",
    });
  });

  it("is empty for an entry without one", () => {
    expect(storedExchange({ exchangeRate: null }, "CHF")).toEqual(
      emptyExchange(),
    );
    expect(storedExchange({}, "CHF")).toEqual(emptyExchange());
  });
});

describe("a change", () => {
  const stored = {
    amountMinor: 10000,
    currency: "EUR",
    exchangeRate: "0.9432",
    convertedAmountMinor: 9432,
  };

  it("sends nothing for the conversion as it was stored", () => {
    expect(
      exchangeUpdate(storedExchange(stored, "CHF"), ctx(10000), stored),
    ).toBeUndefined();
  });

  it("sends nothing when the amount changed: the server converts it again at the stored rate", () => {
    expect(
      exchangeUpdate(storedExchange(stored, "CHF"), ctx(20000), stored),
    ).toBeUndefined();
  });

  it("clears the conversion when the person emptied both fields", () => {
    expect(exchangeUpdate(withRate(""), ctx(10000), stored)).toEqual({
      exchangeRate: null,
    });
    expect(exchangeUpdate(withConverted(""), ctx(10000), stored)).toEqual({
      exchangeRate: null,
    });
  });

  it("has nothing to clear when there was none", () => {
    expect(
      exchangeUpdate(withRate(""), ctx(10000), {
        amountMinor: 10000,
        currency: "EUR",
      }),
    ).toBeUndefined();
  });

  it("sends the new rate or the new converted amount, whichever was typed last", () => {
    expect(exchangeUpdate(withRate("0.95"), ctx(10000), stored)).toEqual({
      exchangeRate: "0.95",
    });
    expect(exchangeUpdate(withConverted("95.00"), ctx(10000), stored)).toEqual({
      convertedAmountMinor: 9500,
    });
  });

  it("does not send what is stored again", () => {
    expect(
      exchangeUpdate(withRate("0.9432"), ctx(10000), stored),
    ).toBeUndefined();
    expect(
      exchangeUpdate(withConverted("94.32"), ctx(10000), stored),
    ).toBeUndefined();
  });

  it("sends what was typed for another currency, the stored conversion being gone with the old one", () => {
    expect(exchangeUpdate(withRate("0.88"), ctx(10000, "USD"), stored)).toEqual(
      { exchangeRate: "0.88" },
    );
    // Prefilled counts as typed, so the new currency is converted at once.
    expect(
      exchangeUpdate(
        prefilledExchange(
          { items: [{ currency: "USD", rate: "0.88", date: "2026-01-01" }] },
          "USD",
        ),
        ctx(10000, "USD"),
        stored,
      ),
    ).toEqual({ exchangeRate: "0.88" });
  });

  it("sends nothing about a conversion for the household's own currency", () => {
    expect(
      exchangeUpdate(emptyExchange(), ctx(10000, "CHF"), stored),
    ).toBeUndefined();
  });
});
