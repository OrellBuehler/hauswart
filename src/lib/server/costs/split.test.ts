import { describe, expect, it } from "vitest";
import {
  amountsFor,
  customSplitBy,
  sharesFor,
  sharesFromAmounts,
} from "./split";

const people = (...bps: number[]) =>
  bps.map((ownershipBps, i) => ({ id: `u${i + 1}`, ownershipBps }));

describe("sharesFor", () => {
  it("splits by ownership", () => {
    expect(sharesFor("ownership", people(5000, 5000))).toEqual([
      { userId: "u1", shareBps: 5000 },
      { userId: "u2", shareBps: 5000 },
    ]);
    expect(sharesFor("ownership", people(7000, 3000))).toEqual([
      { userId: "u1", shareBps: 7000 },
      { userId: "u2", shareBps: 3000 },
    ]);
  });

  it("normalises ownership that does not add up to 100%", () => {
    expect(sharesFor("ownership", people(2500, 2500))).toEqual([
      { userId: "u1", shareBps: 5000 },
      { userId: "u2", shareBps: 5000 },
    ]);
    const thirds = sharesFor("ownership", people(1000, 1000, 1000));
    expect(thirds.reduce((a, s) => a + s.shareBps, 0)).toBe(10000);
    expect(thirds.map((s) => s.shareBps)).toEqual([3334, 3333, 3333]);
  });

  it("leaves out people without a share, and falls back to equal when nobody has one", () => {
    expect(sharesFor("ownership", people(10000, 0))).toEqual([
      { userId: "u1", shareBps: 10000 },
    ]);
    expect(sharesFor("ownership", people(0, 0))).toEqual([
      { userId: "u1", shareBps: 5000 },
      { userId: "u2", shareBps: 5000 },
    ]);
  });

  it("splits equally whatever the ownership", () => {
    expect(sharesFor("equal", people(9000, 1000))).toEqual([
      { userId: "u1", shareBps: 5000 },
      { userId: "u2", shareBps: 5000 },
    ]);
  });

  it("is empty for none and for nobody", () => {
    expect(sharesFor("none", people(5000, 5000))).toEqual([]);
    expect(sharesFor("equal", [])).toEqual([]);
  });

  it("does not depend on the order the people come in", () => {
    const a = sharesFor("ownership", people(1000, 1000, 1000));
    const b = sharesFor("ownership", [...people(1000, 1000, 1000)].reverse());
    expect(b).toEqual(a);
  });
});

describe("amountsFor", () => {
  it("adds up to the amount exactly", () => {
    const shares = sharesFor("ownership", people(3333, 3333, 3334));
    for (const amount of [1, 2, 100, 1001, 99999, -1001]) {
      const parts = amountsFor(amount, shares);
      expect(parts.reduce((a, p) => a + p.amountMinor, 0)).toBe(amount);
    }
  });

  it("gives odd minor units to the larger fraction", () => {
    expect(
      amountsFor(1001, sharesFor("ownership", people(5000, 5000))),
    ).toEqual([
      { userId: "u1", shareBps: 5000, amountMinor: 501 },
      { userId: "u2", shareBps: 5000, amountMinor: 500 },
    ]);
  });

  it("is empty without shares", () => {
    expect(amountsFor(500, [])).toEqual([]);
  });
});

describe("sharesFromAmounts", () => {
  it.each([
    {
      name: "a third and two thirds of 1000.00",
      amounts: [33333, 66667],
      bps: [3333, 6667],
    },
    {
      name: "three equal parts, the odd basis point to the first id",
      amounts: [100, 100, 100],
      bps: [3334, 3333, 3333],
    },
    {
      name: "one cent of a million, which still gets a basis point",
      amounts: [1, 99_999_999],
      bps: [1, 9999],
    },
    {
      name: "two tiny parts, both taken from the largest share",
      amounts: [1, 1, 999_998],
      bps: [1, 1, 9998],
    },
    {
      name: "one person bearing all of it",
      amounts: [4250],
      bps: [10000],
    },
  ])("derives $name", ({ amounts, bps }) => {
    const shares = sharesFromAmounts(
      amounts.map((amountMinor, i) => ({ userId: `u${i + 1}`, amountMinor })),
    );
    expect(shares.map((s) => s.shareBps)).toEqual(bps);
    expect(shares.reduce((a, s) => a + s.shareBps, 0)).toBe(10000);
    expect(shares.every((s) => s.shareBps >= 1)).toBe(true);
    expect(shares.map((s) => s.shareMinor)).toEqual(amounts);
  });

  it("takes the people in user id order whatever order they come in", () => {
    expect(
      sharesFromAmounts([
        { userId: "u2", amountMinor: 66667 },
        { userId: "u1", amountMinor: 33333 },
      ]),
    ).toEqual([
      { userId: "u1", shareBps: 3333, shareMinor: 33333 },
      { userId: "u2", shareBps: 6667, shareMinor: 66667 },
    ]);
  });
});

describe("amountsFor with exact amounts", () => {
  const exact = (...amounts: number[]) =>
    sharesFromAmounts(
      amounts.map((amountMinor, i) => ({ userId: `u${i + 1}`, amountMinor })),
    );

  it.each([
    {
      name: "the stored amounts, where the basis points would give 333.30 and 666.70",
      amount: 100000,
      shares: exact(33333, 66667),
      parts: [33333, 66667],
      byBps: [33330, 66670],
    },
    {
      name: "a refund, with the entry's sign",
      amount: -100000,
      shares: exact(33333, 66667),
      parts: [-33333, -66667],
      byBps: [-33330, -66670],
    },
    {
      name: "one cent of a million",
      amount: 100_000_000,
      shares: exact(1, 99_999_999),
      parts: [1, 99_999_999],
      byBps: [10000, 99_990_000],
    },
    {
      name: "three people with a remainder (33.33, 33.34, 33.34 of 100.01)",
      amount: 10001,
      shares: exact(3333, 3334, 3334),
      parts: [3333, 3334, 3334],
      byBps: [3333, 3335, 3333],
    },
    {
      name: "a thousand among three",
      amount: 100000,
      shares: exact(33333, 33333, 33334),
      parts: [33333, 33333, 33334],
      byBps: [33330, 33330, 33340],
    },
  ])("reads $name", ({ amount, shares, parts, byBps }) => {
    expect(amountsFor(amount, shares).map((p) => p.amountMinor)).toEqual(parts);
    const bpsOnly = shares.map(({ userId, shareBps }) => ({
      userId,
      shareBps,
    }));
    expect(amountsFor(amount, bpsOnly).map((p) => p.amountMinor)).toEqual(
      byBps,
    );
    expect(
      customSplitBy({ splitMode: "custom", amountMinor: amount }, shares),
    ).toBe("amount");
  });

  it.each([
    {
      name: "amounts that no longer add up to the amount",
      amount: 120000,
      shares: exact(33333, 66667),
    },
    {
      name: "a share without an amount",
      amount: 100000,
      shares: [
        { userId: "u1", shareBps: 3333, shareMinor: 33333 },
        { userId: "u2", shareBps: 6667, shareMinor: null },
      ],
    },
  ])("falls back to the basis points for $name", ({ amount, shares }) => {
    const parts = amountsFor(amount, shares);
    expect(parts.map((p) => p.amountMinor)).toEqual(
      amountsFor(
        amount,
        shares.map(({ userId, shareBps }) => ({ userId, shareBps })),
      ).map((p) => p.amountMinor),
    );
    expect(parts.reduce((a, p) => a + p.amountMinor, 0)).toBe(amount);
    expect(
      customSplitBy({ splitMode: "custom", amountMinor: amount }, shares),
    ).toBe("percent");
  });

  it("says how a split was entered only for a custom split", () => {
    const half = [
      { userId: "u1", shareBps: 5000 },
      { userId: "u2", shareBps: 5000 },
    ];
    expect(customSplitBy({ splitMode: "custom", amountMinor: 100 }, half)).toBe(
      "percent",
    );
    expect(customSplitBy({ splitMode: "equal", amountMinor: 100 }, half)).toBe(
      null,
    );
    expect(customSplitBy({ splitMode: "none", amountMinor: 100 }, [])).toBe(
      null,
    );
  });
});
