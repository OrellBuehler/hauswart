import { describe, expect, it } from "vitest";
import { FINE } from "./cells";
import {
  partsFromAmounts,
  partsFromPercents,
  partsFromWeights,
  splitAmongPayers,
  splitForParts,
} from "./persons";

const v = (userId: string, minor: number) => ({
  userId,
  fine: Math.round(minor * FINE),
});
const parts = (entries: [string, number][]) => new Map(entries);
const people = [
  { id: "a", ownershipBps: 5000 },
  { id: "b", ownershipBps: 5000 },
  { id: "c", ownershipBps: 0 },
];

describe("partsFromAmounts", () => {
  it.each([
    [
      "exact amounts are taken as they are",
      1000,
      [v("a", 300), v("b", 700)],
      {
        ok: true,
        parts: parts([
          ["a", 300],
          ["b", 700],
        ]),
        weighted: false,
      },
    ],
    [
      "a person with nothing is left out",
      1000,
      [v("a", 1000), v("b", 0)],
      { ok: true, parts: parts([["a", 1000]]), weighted: false },
    ],
    [
      "sub-cent values are weights, divided by largest remainder (ties to the earlier id)",
      10000,
      [v("a", 3333.333333), v("b", 3333.333333), v("c", 3333.333334)],
      {
        ok: true,
        parts: parts([
          ["a", 3334],
          ["b", 3333],
          ["c", 3333],
        ]),
        weighted: true,
      },
    ],
    [
      "values a cent off per person are weights",
      10000,
      [v("a", 3333), v("b", 3333), v("c", 3333)],
      {
        ok: true,
        parts: parts([
          ["a", 3334],
          ["b", 3333],
          ["c", 3333],
        ]),
        weighted: true,
      },
    ],
  ] as const)("%s", (_name, abs, values, result) => {
    expect(partsFromAmounts(abs, values)).toEqual(result);
  });

  it("refuses values further off than a cent per person, and a row where nobody bears anything", () => {
    expect(partsFromAmounts(10000, [v("a", 3000), v("b", 3000)])).toMatchObject(
      {
        ok: false,
        code: "shares_do_not_add_up",
      },
    );
    expect(partsFromAmounts(10000, [v("a", 9997)])).toMatchObject({
      ok: false,
      code: "shares_do_not_add_up",
    });
    expect(partsFromAmounts(10000, [v("a", 0)])).toMatchObject({
      ok: false,
      code: "no_share",
    });
  });
});

describe("partsFromPercents and partsFromWeights", () => {
  const pct = (userId: string, percent: number) => ({
    userId,
    fine: Math.round(percent * 100 * FINE),
  });
  it("divides by percent within 0.1 points per person, and says so when they do not add up to exactly 100", () => {
    expect(
      partsFromPercents(10000, [
        pct("a", 33.3),
        pct("b", 33.3),
        pct("c", 33.3),
      ]),
    ).toEqual({
      ok: true,
      parts: parts([
        ["a", 3334],
        ["b", 3333],
        ["c", 3333],
      ]),
      weighted: true,
    });
    expect(partsFromPercents(10000, [pct("a", 50), pct("b", 50.2)])).toEqual({
      ok: true,
      parts: parts([
        ["a", 4990],
        ["b", 5010],
      ]),
      weighted: true,
    });
    expect(partsFromPercents(10001, [pct("a", 50), pct("b", 50)])).toEqual({
      ok: true,
      parts: parts([
        ["a", 5001],
        ["b", 5000],
      ]),
      weighted: false,
    });
    expect(
      partsFromPercents(10000, [pct("a", 50), pct("b", 40)]),
    ).toMatchObject({
      ok: false,
    });
  });

  it("divides by any weights", () => {
    expect(partsFromWeights(900, [v("a", 2), v("b", 1)])).toEqual({
      ok: true,
      parts: parts([
        ["a", 600],
        ["b", 300],
      ]),
      weighted: false,
    });
    expect(partsFromWeights(900, [])).toMatchObject({
      ok: false,
      code: "no_share",
    });
  });
});

describe("splitForParts", () => {
  it("books an equal split among everybody as equal", () => {
    expect(
      splitForParts(
        9000,
        parts([
          ["a", 3000],
          ["b", 3000],
          ["c", 3000],
        ]),
        people,
      ),
    ).toEqual({
      splitMode: "equal",
      participantIds: null,
    });
  });

  it("books an equal split among some as equal with participants, to the cent as the server splits it", () => {
    expect(
      splitForParts(
        1001,
        parts([
          ["a", 501],
          ["b", 500],
        ]),
        people,
      ),
    ).toEqual({
      splitMode: "equal",
      participantIds: ["a", "b"],
    });
    // The remainder cent on the later id is not what equal would book.
    expect(
      splitForParts(
        1001,
        parts([
          ["a", 500],
          ["b", 501],
        ]),
        people,
      ),
    ).toEqual({
      splitMode: "custom",
      shareAmounts: [
        { userId: "a", amountMinor: 500 },
        { userId: "b", amountMinor: 501 },
      ],
    });
  });

  it("books anything else as exact amounts", () => {
    expect(
      splitForParts(
        1000,
        parts([
          ["b", 700],
          ["a", 300],
        ]),
        people,
      ),
    ).toEqual({
      splitMode: "custom",
      shareAmounts: [
        { userId: "a", amountMinor: 300 },
        { userId: "b", amountMinor: 700 },
      ],
    });
  });
});

describe("splitAmongPayers", () => {
  it.each([
    [
      "two payers, two people, exact",
      [600, 400],
      [
        ["a", 500],
        ["b", 500],
      ],
    ],
    [
      "three payers, odd cents",
      [3333, 3333, 3335],
      [
        ["a", 3334],
        ["b", 3333],
        ["c", 3334],
      ],
    ],
    [
      "a tiny payment",
      [1, 9999],
      [
        ["a", 7001],
        ["b", 2999],
      ],
    ],
    ["payers who bear nothing", [5000, 5000], [["c", 10000]]],
    [
      "many people, uneven",
      [1234, 5678, 3088],
      [
        ["a", 1],
        ["b", 4999],
        ["c", 5000],
      ],
    ],
  ] as const)(
    "%s: each entry and each person's total add up to the minor unit",
    (_name, paid, shares) => {
      const payers = paid.map((amountMinor, i) => ({
        userId: ["a", "b", "c"][i]!,
        amountMinor,
      }));
      const split = splitAmongPayers(
        payers,
        new Map(shares as unknown as [string, number][]),
      );
      for (const [i, entry] of split.entries()) {
        expect(entry.amountMinor).toBe(paid[i]);
        expect([...entry.parts.values()].reduce((x, y) => x + y, 0)).toBe(
          paid[i],
        );
        for (const part of entry.parts.values())
          expect(part).toBeGreaterThan(0);
      }
      for (const [userId, share] of shares) {
        const total = split.reduce(
          (acc, e) => acc + (e.parts.get(userId) ?? 0),
          0,
        );
        expect([userId, total]).toEqual([userId, share]);
      }
    },
  );

  it("splits in proportion to what each paid", () => {
    const split = splitAmongPayers(
      [
        { userId: "a", amountMinor: 6000 },
        { userId: "b", amountMinor: 4000 },
      ],
      parts([
        ["a", 5000],
        ["b", 5000],
      ]),
    );
    expect(split.map((e) => Object.fromEntries(e.parts))).toEqual([
      { a: 3000, b: 3000 },
      { a: 2000, b: 2000 },
    ]);
  });
});
