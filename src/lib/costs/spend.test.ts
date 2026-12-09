import { describe, expect, it } from "vitest";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { expensesShown, householdPart } from "./spend";

type Bearer = NonNullable<CostEntry["bearers"]>[number];

const bearer = (
  id: string,
  amountMinor: number,
  over: Partial<Bearer> = {},
): Bearer => ({
  userId: over.outside ? null : id,
  participantId: over.outside ? id : null,
  name: id,
  outside: false,
  shareBps: 0,
  amountMinor,
  convertedAmountMinor: null,
  ...over,
});

const cost = (over: Partial<CostEntry>): CostEntry =>
  ({
    amountMinor: 10_000,
    currency: "CHF",
    countsAsExpense: true,
    bearers: [],
    convertedAmountMinor: null,
    convertedCurrency: null,
    ...over,
  }) as CostEntry;

describe("the household's part of an entry", () => {
  const cases: [string, CostEntry, number | null][] = [
    ["an entry in the household currency", cost({}), 10_000],
    [
      "an entry in another currency with a conversion counts by it",
      cost({
        currency: "EUR",
        convertedAmountMinor: 9_433,
        convertedCurrency: "CHF",
      }),
      9_433,
    ],
    [
      "an entry in another currency without a conversion counts for nothing",
      cost({ currency: "EUR" }),
      null,
    ],
    [
      "a refund stays negative",
      cost({ amountMinor: -2_500, convertedAmountMinor: null }),
      -2_500,
    ],
  ];
  it.each(cases)("%s", (_name, entry, expected) => {
    expect(householdPart(entry, "CHF", false)).toBe(expected);
  });

  const group: [string, CostEntry, number | null][] = [
    [
      "members' parts only: what an outside person bears is not the household's",
      cost({
        bearers: [
          bearer("anna", 4_000),
          bearer("ben", 3_000),
          bearer("carla", 3_000, { outside: true }),
        ],
      }),
      7_000,
    ],
    [
      "an entry that is not split is the household's alone",
      cost({ bearers: [] }),
      10_000,
    ],
    [
      "nothing when only outside people bear it",
      cost({ bearers: [bearer("carla", 10_000, { outside: true })] }),
      0,
    ],
    [
      "converted parts in another currency",
      cost({
        currency: "EUR",
        convertedAmountMinor: 9_433,
        convertedCurrency: "CHF",
        bearers: [
          bearer("anna", 5_000, { convertedAmountMinor: 4_717 }),
          bearer("carla", 5_000, {
            outside: true,
            convertedAmountMinor: 4_716,
          }),
        ],
      }),
      4_717,
    ],
    [
      "another currency without a conversion counts for nothing",
      cost({
        currency: "EUR",
        bearers: [bearer("anna", 10_000)],
      }),
      null,
    ],
  ];
  it.each(group)("in a group book: %s", (_name, entry, expected) => {
    expect(householdPart(entry, "CHF", true)).toBe(expected);
  });
});

describe("the expenses of the entries on screen", () => {
  it("adds what counts as an expense, converted where there is a rate", () => {
    const entries = [
      cost({ amountMinor: 10_000 }),
      cost({ amountMinor: 5_000, countsAsExpense: false }),
      cost({
        currency: "EUR",
        convertedAmountMinor: 9_433,
        convertedCurrency: "CHF",
      }),
      cost({ currency: "USD" }),
      cost({ amountMinor: -1_000 }),
    ];
    expect(expensesShown(entries, "CHF", false)).toEqual({
      totalMinor: 18_433,
      withoutRate: 1,
    });
  });

  it("is the household's part in a group book", () => {
    const entries = [
      cost({
        bearers: [
          bearer("anna", 6_000),
          bearer("carla", 4_000, { outside: true }),
        ],
      }),
      cost({
        bearers: [bearer("ben", 2_000), bearer("anna", 2_000)],
        amountMinor: 4_000,
      }),
    ];
    expect(expensesShown(entries, "CHF", true).totalMinor).toBe(10_000);
  });

  it("takes the household's part of the entries of a group book only, in a list of every book", () => {
    const grouped = cost({
      amountMinor: 20_000,
      bookId: "trip",
      bearers: [
        bearer("u1", 5_000),
        bearer("u2", 5_000),
        bearer("p1", 10_000, { outside: true }),
      ],
    });
    const ordinary = cost({ amountMinor: 3_000, bookId: "home" });
    expect(
      expensesShown(
        [grouped, ordinary],
        "CHF",
        (entry) => entry.bookId === "trip",
      ).totalMinor,
    ).toBe(13_000);
  });
});
