import { describe, expect, it } from "vitest";
import { allocate, compareIds, minor } from "#lib/money.ts";
import { personBalances, newLedger } from "./ledger";
import {
  amountsFor,
  customSplitBy,
  sharesFor,
  sharesFromAmounts,
  type Share,
} from "./split";
import { settle } from "./summary";

const people = (...bps: number[]) =>
  bps.map((ownershipBps, i) => ({ id: `u${i + 1}`, ownershipBps }));
/** A share split by basis points alone, as `sharesFor` and the readers of a percent split have it. */
const share = (userId: string, shareBps: number): Share => ({
  userId,
  shareBps,
  shareMinor: null,
});

describe("sharesFor", () => {
  it("splits by ownership", () => {
    expect(sharesFor("ownership", people(5000, 5000))).toEqual([
      share("u1", 5000),
      share("u2", 5000),
    ]);
    expect(sharesFor("ownership", people(7000, 3000))).toEqual([
      share("u1", 7000),
      share("u2", 3000),
    ]);
  });

  it("normalises ownership that does not add up to 100%", () => {
    expect(sharesFor("ownership", people(2500, 2500))).toEqual([
      share("u1", 5000),
      share("u2", 5000),
    ]);
    const thirds = sharesFor("ownership", people(1000, 1000, 1000));
    expect(thirds.reduce((a, s) => a + s.shareBps, 0)).toBe(10000);
    expect(thirds.map((s) => s.shareBps)).toEqual([3334, 3333, 3333]);
  });

  it("leaves out people without a share, and falls back to equal when nobody has one", () => {
    expect(sharesFor("ownership", people(10000, 0))).toEqual([
      share("u1", 10000),
    ]);
    expect(sharesFor("ownership", people(0, 0))).toEqual([
      share("u1", 5000),
      share("u2", 5000),
    ]);
  });

  it("splits equally whatever the ownership", () => {
    expect(sharesFor("equal", people(9000, 1000))).toEqual([
      share("u1", 5000),
      share("u2", 5000),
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

/**
 * The derivation the mobile app mirrors (`CustomSplit.kt`, `sharesFromAmounts`): ids `u01`, `u02`, ... in that order.
 * Keep the rows in step with it.
 */
const DERIVATIONS = [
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
    name: "equal amounts may differ by one basis point, the earlier id first",
    amounts: [3333, 3334, 3334],
    bps: [3333, 3334, 3333],
  },
  {
    name: "one cent of a million, which still gets a basis point",
    amounts: [1, 99_999_999],
    bps: [1, 9999],
  },
  {
    name: "two tiny parts",
    amounts: [1, 1, 999_998],
    bps: [1, 1, 9998],
  },
  {
    name: "one person bearing all of it",
    amounts: [4250],
    bps: [10000],
  },
  {
    // A plain split gives [5000, 5000, 0]; taking the reserved point from the largest share made it [4999, 5000, 1].
    name: "a tiny part next to two near-equal ones, without reversing them",
    amounts: [500_001, 499_998, 1],
    bps: [5000, 4999, 1],
  },
  {
    // Round 1: [9999, 1, 0]; round 2 splits 9999 among the first two: [9999, 0]; round 3 gives the first 9998.
    name: "a part that loses its point once another one is reserved (three rounds)",
    amounts: [23_691, 1, 1],
    bps: [9998, 1, 1],
  },
  {
    name: "twenty people, nineteen of them with one cent",
    amounts: [...Array.from({ length: 19 }, () => 1), 99_999_981],
    bps: [...Array.from({ length: 19 }, () => 1), 9981],
  },
  {
    // Round 1 leaves the thirteen small parts at 0; round 2 splits 9987 among the other seven.
    name: "twenty people, thirteen of them reserved",
    amounts: [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1_000_003, 2_000_005, 1_500_001,
      700_000, 3_000_000, 999_999, 1_234_567, 89,
    ],
    bps: [
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 957, 1914, 1436, 670, 2871, 957, 1182,
      1,
    ],
  },
];

const idOf = (i: number) => `u${String(i + 1).padStart(2, "0")}`;
const named = (amounts: readonly number[]) =>
  amounts.map((amountMinor, i) => ({ userId: idOf(i), amountMinor }));

/** A small seeded generator, so the random cases are the same on every run. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("sharesFromAmounts", () => {
  it.each(DERIVATIONS)("derives $name", ({ amounts, bps }) => {
    const shares = sharesFromAmounts(named(amounts));
    expect(shares.map((s) => s.shareBps)).toEqual(bps);
    expect(shares.reduce((a, s) => a + s.shareBps, 0)).toBe(10000);
    expect(shares.every((s) => s.shareBps >= 1)).toBe(true);
    expect(shares.map((s) => s.shareMinor)).toEqual(amounts);
  });

  it("answers nobody for nobody", () => {
    expect(sharesFromAmounts([])).toEqual([]);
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

  it.each([
    {
      name: "mixed sizes",
      seed: 1,
      amount: (next: () => number) => {
        const r = next();
        if (r < 0.4) return 1 + Math.floor(next() * 3);
        if (r < 0.6) return 1 + Math.floor(next() * 200);
        return 1 + Math.floor(next() * 2_000_000);
      },
    },
    {
      // Near-equal large parts next to tiny ones: where taking a point from the largest share reversed the order.
      name: "near ties next to tiny parts",
      seed: 2,
      amount: (next: () => number, base: number) =>
        next() < 0.5
          ? 1 + Math.floor(next() * 4)
          : Math.max(1, base + Math.floor(next() * 7) - 3),
    },
  ])(
    "keeps the order of the amounts, the sum and the minimum over random cases ($name)",
    ({ seed, amount }) => {
      const next = random(seed);
      for (let run = 0; run < 3000; run++) {
        const n = 1 + Math.floor(next() * 20);
        const base = 1 + Math.floor(next() * 1_000_000);
        const amounts = Array.from({ length: n }, () => amount(next, base));
        const bps = sharesFromAmounts(named(amounts)).map((s) => s.shareBps);
        expect(bps.reduce((a, b) => a + b, 0)).toBe(10000);
        expect(Math.min(...bps)).toBeGreaterThanOrEqual(1);
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            if ((amounts[i] as number) > (amounts[j] as number)) {
              expect(bps[i]).toBeGreaterThanOrEqual(bps[j] as number);
            }
          }
        }
        // The same people in another order get the same points.
        const shuffled = named(amounts).reverse();
        expect(
          Object.fromEntries(
            sharesFromAmounts(shuffled).map((s) => [s.userId, s.shareBps]),
          ),
        ).toEqual(Object.fromEntries(bps.map((b, i) => [idOf(i), b])));
        // Nobody needs a reserved point: exactly the plain largest-remainder split.
        const plain = allocate(minor(10000), amounts).map(Number);
        if (plain.every((b) => b > 0)) expect(bps).toEqual(plain);
      }
    },
  );
});

describe("amountsFor with exact amounts", () => {
  const exact = (...amounts: number[]) =>
    sharesFromAmounts(
      amounts.map((amountMinor, i) => ({ userId: `u${i + 1}`, amountMinor })),
    );
  const bpsOnly = (shares: readonly Share[]) =>
    shares.map(({ userId, shareBps }) => share(userId, shareBps));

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
    expect(
      amountsFor(amount, bpsOnly(shares)).map((p) => p.amountMinor),
    ).toEqual(byBps);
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
    {
      name: "a stored amount of zero, even though the rest adds up",
      amount: 100,
      shares: [
        { userId: "u1", shareBps: 5000, shareMinor: 100 },
        { userId: "u2", shareBps: 5000, shareMinor: 0 },
      ],
    },
    {
      name: "a negative stored amount, even though the sum is right",
      amount: 100,
      shares: [
        { userId: "u1", shareBps: 5000, shareMinor: 150 },
        { userId: "u2", shareBps: 5000, shareMinor: -50 },
      ],
    },
  ])("falls back to the basis points for $name", ({ amount, shares }) => {
    const parts = amountsFor(amount, shares);
    expect(parts.map((p) => p.amountMinor)).toEqual(
      amountsFor(amount, bpsOnly(shares)).map((p) => p.amountMinor),
    );
    expect(parts.reduce((a, p) => a + p.amountMinor, 0)).toBe(amount);
    expect(
      customSplitBy({ splitMode: "custom", amountMinor: amount }, shares),
    ).toBe("percent");
  });

  it("says how a split was entered only for a custom split", () => {
    const half = [share("u1", 5000), share("u2", 5000)];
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

describe("the order of user ids, which decides who gets a remainder", () => {
  // Danish collation reads "aa" as "å", after "z": a locale-aware sort would put the second id first.
  const first = "3aa1c0de-0000-4000-8000-000000000001";
  const second = "3b01c0de-0000-4000-8000-000000000002";

  it("compares by code unit, never by locale", () => {
    expect(compareIds(first, second)).toBeLessThan(0);
    expect(compareIds(second, first)).toBeGreaterThan(0);
    expect(compareIds(first, first)).toBe(0);
    expect(first.localeCompare(second, "da")).toBeGreaterThan(0);
  });

  it("gives the remainder to the earlier id in every split", () => {
    const pair = [
      { id: second, ownershipBps: 5000 },
      { id: first, ownershipBps: 5000 },
    ];
    const third = { id: "3c00c0de-0000-4000-8000-000000000003" };
    expect(
      sharesFor("equal", [...pair, { ...third, ownershipBps: 0 }]).map((s) => [
        s.userId,
        s.shareBps,
      ]),
    ).toEqual([
      [first, 3334],
      [second, 3333],
      [third.id, 3333],
    ]);
    expect(
      amountsFor(101, sharesFor("equal", pair)).map((p) => [
        p.userId,
        p.amountMinor,
      ]),
    ).toEqual([
      [first, 51],
      [second, 50],
    ]);
    expect(
      sharesFromAmounts([
        { userId: second, amountMinor: 1 },
        { userId: first, amountMinor: 1 },
        { userId: third.id, amountMinor: 1 },
      ]).map((s) => [s.userId, s.shareBps]),
    ).toEqual([
      [first, 3334],
      [second, 3333],
      [third.id, 3333],
    ]);
  });

  it("settles and lists people with the same balance or name by id", () => {
    expect(
      settle([
        { userId: second, balanceMinor: -50 },
        { userId: first, balanceMinor: -50 },
        { userId: "z", balanceMinor: 100 },
      ]).map((t) => t.fromUserId),
    ).toEqual([first, second]);
    expect(
      personBalances(newLedger(), [
        { id: second, name: "Anna" },
        { id: first, name: "Anna" },
      ]).map((p) => p.userId),
    ).toEqual([first, second]);
  });
});
