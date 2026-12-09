import { describe, expect, it } from "vitest";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { formatMoney } from "#lib/format-money.ts";
import {
  byAmount,
  conversionLine,
  conversionOf,
  lacksRate,
  payerLine,
  payerSummary,
} from "./entry-display";

type Payer = NonNullable<CostEntry["payers"]>[number];

const payer = (
  id: string,
  name: string,
  amountMinor: number,
  outside = false,
): Payer => ({
  userId: outside ? null : id,
  participantId: outside ? id : null,
  name,
  outside,
  amountMinor,
  convertedAmountMinor: null,
});

const entry = (over: Partial<CostEntry>): CostEntry =>
  ({
    amountMinor: 10_000,
    currency: "CHF",
    paidByUserId: null,
    paidByName: null,
    payers: [],
    convertedAmountMinor: null,
    convertedCurrency: null,
    exchangeRate: null,
    ...over,
  }) as CostEntry;

describe("who paid, in a line", () => {
  const cases: [string, CostEntry, string | null][] = [
    ["nobody", entry({}), null],
    [
      "one member",
      entry({ payers: [payer("u1", "Anna", 10_000)], paidByName: "Anna" }),
      "Anna",
    ],
    [
      "one person outside the household is marked",
      entry({ payers: [payer("p1", "Carla", 10_000, true)] }),
      "Carla (extern)",
    ],
    [
      "an older server: the one payer of the column",
      entry({ payers: undefined, paidByUserId: "u1", paidByName: "Anna" }),
      "Anna",
    ],
  ];
  it.each(cases)("%s", (_name, e, expected) => {
    expect(payerSummary(e)).toBe(expected);
  });

  it("names each payer with what they paid when there are several", () => {
    const e = entry({
      payers: [payer("u1", "Anna", 6_000), payer("u2", "Ben", 4_000)],
      paidByName: "Anna",
    });
    expect(payerLine(e)).toBe(
      `Anna ${formatMoney(6_000, "CHF")}, Ben ${formatMoney(4_000, "CHF")}`,
    );
    expect(payerSummary(e)).toBeNull();
  });

  it("lists the biggest payer first, and by name among equals, whatever order the API gave", () => {
    const e = entry({
      payers: [
        payer("u2", "Ben", 2_000),
        payer("u1", "Anna", 6_000),
        payer("u3", "Carla", 2_000),
      ],
    });
    expect(payerLine(e)).toBe(
      `Anna ${formatMoney(6_000, "CHF")}, Ben ${formatMoney(2_000, "CHF")}, Carla ${formatMoney(2_000, "CHF")}`,
    );
    expect(
      byAmount([
        { name: "Anna", amountMinor: -500 },
        { name: "Ben", amountMinor: -900 },
      ]).map((r) => r.name),
    ).toEqual(["Ben", "Anna"]);
  });

  it("orders names that are equal in amount by the language of the page, not the host's", () => {
    const rows = [
      { name: "\u00c5sa", amountMinor: 1_000 },
      { name: "Zoe", amountMinor: 1_000 },
    ];
    // A Swedish page puts "Å" after "Z", a German one with "A".
    expect(byAmount(rows, "sv").map((r) => r.name)).toEqual([
      "Zoe",
      "\u00c5sa",
    ]);
    expect(byAmount(rows, "de").map((r) => r.name)).toEqual([
      "\u00c5sa",
      "Zoe",
    ]);
  });

  it("has no line for one payer", () => {
    expect(
      payerLine(entry({ payers: [payer("u1", "Anna", 10_000)] })),
    ).toBeNull();
  });
});

describe("an entry in another currency", () => {
  const eur = entry({
    currency: "EUR",
    amountMinor: 10_000,
    exchangeRate: "0.9433",
    convertedAmountMinor: 9_433,
    convertedCurrency: "CHF",
  });

  it("shows what it came to in the household currency", () => {
    expect(conversionOf(eur, "CHF")).toEqual({
      amountMinor: 9_433,
      currency: "CHF",
    });
    expect(conversionLine(eur, "CHF")).toBe(
      `${formatMoney(10_000, "EUR")} · ${formatMoney(9_433, "CHF")}`,
    );
    expect(lacksRate(eur, "CHF")).toBe(false);
  });

  it("has no conversion in the household currency", () => {
    const chf = entry({});
    expect(conversionOf(chf, "CHF")).toBeNull();
    expect(conversionLine(chf, "CHF")).toBeNull();
    expect(lacksRate(chf, "CHF")).toBe(false);
  });

  it("lacks a rate when it has no conversion, and does not count in the balances", () => {
    const none = entry({ currency: "USD" });
    expect(conversionOf(none, "CHF")).toBeNull();
    expect(conversionLine(none, "CHF")).toBeNull();
    expect(lacksRate(none, "CHF")).toBe(true);
  });

  it("does not count a conversion into a currency the household no longer uses", () => {
    expect(lacksRate(eur, "EUR")).toBe(false);
    expect(lacksRate({ ...eur, currency: "USD" }, "EUR")).toBe(true);
    expect(conversionOf({ ...eur, currency: "USD" }, "EUR")).toBeNull();
  });
});
