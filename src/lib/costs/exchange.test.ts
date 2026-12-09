import { describe, expect, it } from "vitest";
import {
  convertBetween,
  convertMinor,
  householdAmount,
  impliedRate,
  impliedRateBetween,
  isExchangeRate,
  MAX_RATE,
  MIN_RATE,
} from "./exchange";

const LIMIT = 100_000_000_000;

describe("isExchangeRate", () => {
  it.each([
    ["0.9432", true],
    ["1", true],
    ["12", true],
    ["0.000000000001", true],
    ["999999.999999999999", true],
    ["1.10", true],
    ["0", false],
    ["0.0", false],
    ["0.0000000000000", false],
    ["-1", false],
    ["+1", false],
    [".5", false],
    ["1.", false],
    ["1,5", false],
    ["1e3", false],
    [" 1", false],
    ["1 ", false],
    ["1'000", false],
    ["1000000", false],
    ["0.9999999999999", false],
    ["", false],
    ["abc", false],
  ])("%j is %s", (text, expected) => {
    expect(isExchangeRate(text)).toBe(expected);
  });
});

describe("convertMinor", () => {
  // amount (minor units), rate, exponent of the amount's currency, exponent of the target, expected
  const cases: [number, string, number, number, number | null][] = [
    // EUR to CHF, both two digits
    [10000, "0.9432", 2, 2, 9432],
    [10000, "1", 2, 2, 10000],
    [10001, "0.9432", 2, 2, 9433], // 9433.4... rounds down? 10001 x 0.9432 = 9432.9432 -> 9433
    [1, "0.5", 2, 2, 1], // 0.5 rounds half up to 1
    [1, "0.4999", 2, 2, null], // 0.4999 rounds to 0: not a conversion
    [3, "0.5", 2, 2, 2], // 1.5 rounds half up to 2
    [5, "0.5", 2, 2, 3], // 2.5 rounds half up to 3
    // a refund rounds like the expense it reverses
    [-5, "0.5", 2, 2, -3],
    [-10000, "0.9432", 2, 2, -9432],
    // JPY (0 digits) to CHF (2 digits): 10000 yen at 0.0059 = 59.00 CHF
    [10000, "0.0059", 0, 2, 5900],
    [1, "0.0059", 0, 2, 1], // 0.59 minor units
    // CHF (2) to JPY (0): 100.00 CHF at 168.5 = 16850 yen
    [10000, "168.5", 2, 0, 16850],
    // KWD (3 digits) to CHF (2 digits): 1.000 KWD at 2.9 = 2.90 CHF
    [1000, "2.9", 3, 2, 290],
    // a rate with the most digits
    [123456789, "0.123456789012", 2, 2, 15241579],
    // the largest amount at rate 1
    [LIMIT, "1", 2, 2, LIMIT],
    // past the limit
    [LIMIT, "1.01", 2, 2, null],
    // not a rate
    [100, "0", 2, 2, null],
    [100, "abc", 2, 2, null],
    [100, "1,5", 2, 2, null],
  ];
  it.each(cases)("%i at %s (%i -> %i digits) is %s", (a, r, f, t, expected) => {
    expect(convertMinor(a, r, f, t, LIMIT)).toBe(expected);
  });

  it("is exact where a float would not be", () => {
    // 0.1 + 0.2 style traps: 33333 x 0.3 is 9999.9 exactly; a float gives 9999.900000000001
    expect(convertMinor(33333, "0.3", 2, 2, LIMIT)).toBe(10000);
    // 1.005 x 100 is 100.49999999999999 in floats; exact arithmetic says 100.5, which rounds half up
    expect(convertMinor(100, "1.005", 2, 2, LIMIT)).toBe(101);
  });

  it("gives the same magnitude for an expense and its refund", () => {
    for (const amount of [1, 7, 99, 12345, 99999]) {
      for (const rate of ["0.5", "0.9432", "1.0049", "168.5", "0.0059"]) {
        const up = convertMinor(amount, rate, 2, 2, LIMIT);
        const down = convertMinor(-amount, rate, 2, 2, LIMIT);
        expect(down === null ? null : -down).toBe(up);
      }
    }
  });
});

describe("impliedRate", () => {
  const cases: [number, number, number, number, string][] = [
    // 100.00 EUR charged as 94.32 CHF
    [10000, 9432, 2, 2, "0.9432"],
    [10000, 10000, 2, 2, "1"],
    [10000, 11000, 2, 2, "1.1"],
    // 10'000 yen charged as 59.00 CHF
    [10000, 5900, 0, 2, "0.0059"],
    // 100.00 CHF charged as 16850 yen
    [10000, 16850, 2, 0, "168.5"],
    // 1.000 KWD charged as 2.90 CHF
    [1000, 290, 3, 2, "2.9"],
    // rounded half up at twelve places: 2/3
    [3, 2, 2, 2, "0.666666666667"],
    // signs do not matter
    [-10000, -9432, 2, 2, "0.9432"],
    [10000, -9432, 2, 2, "0.9432"],
    // a rate too small or too large to store is pulled into range
    [100_000_000_000_000, 1, 2, 2, MIN_RATE],
    [1, 100_000_000_000, 2, 2, MAX_RATE],
  ];
  it.each(cases)("%i -> %i (%i -> %i digits) is %s", (a, c, f, t, expected) => {
    expect(impliedRate(a, c, f, t)).toBe(expected);
  });

  it("is a rate the server accepts, whatever the amounts", () => {
    for (const [a, c] of [
      [1, 1],
      [7, 5],
      [99999, 3],
      [3, 99999],
      [100_000_000_000, 100_000_000_000],
      [12345, 6789],
    ] as const) {
      expect(isExchangeRate(impliedRate(a, c, 2, 2))).toBe(true);
    }
  });

  it("converts back to the amount entered, within a minor unit, for ordinary rates", () => {
    for (const [a, c] of [
      [10000, 9432],
      [12345, 11699],
      [5000, 5413],
      [250, 236],
      [987654, 931234],
    ] as const) {
      const rate = impliedRate(a, c, 2, 2);
      expect(convertMinor(a, rate, 2, 2, LIMIT)).toBe(c);
    }
  });
});

describe("with currency codes", () => {
  it("reads the minor-unit digits of both currencies", () => {
    expect(convertBetween(10000, "0.0059", "JPY", "CHF", LIMIT)).toBe(5900);
    expect(convertBetween(10000, "168.5", "CHF", "JPY", LIMIT)).toBe(16850);
    expect(convertBetween(1000, "2.9", "KWD", "CHF", LIMIT)).toBe(290);
    expect(impliedRateBetween(10000, 5900, "JPY", "CHF")).toBe("0.0059");
  });
});

describe("householdAmount", () => {
  const base = {
    amountMinor: 10000,
    currency: "EUR",
    baseAmountMinor: null,
    baseCurrency: null,
  };
  it("is the amount itself in the household currency, whatever a conversion says", () => {
    expect(householdAmount({ ...base, currency: "CHF" }, "CHF")).toBe(10000);
    expect(
      householdAmount(
        {
          ...base,
          currency: "CHF",
          baseAmountMinor: 1,
          baseCurrency: "CHF",
        },
        "CHF",
      ),
    ).toBe(10000);
  });

  it("is the frozen conversion when it is into the household currency", () => {
    expect(
      householdAmount(
        { ...base, baseAmountMinor: 9432, baseCurrency: "CHF" },
        "CHF",
      ),
    ).toBe(9432);
  });

  it("leaves out an amount without a conversion and one into a currency the household no longer uses", () => {
    expect(householdAmount(base, "CHF")).toBeNull();
    // The household moved to the euro: the entry is in it now, whatever its old conversion into francs said.
    expect(
      householdAmount(
        { ...base, baseAmountMinor: 9432, baseCurrency: "CHF" },
        "EUR",
      ),
    ).toBe(10000);
    expect(
      householdAmount(
        { ...base, baseAmountMinor: 9432, baseCurrency: "CHF" },
        "USD",
      ),
    ).toBeNull();
  });
});
