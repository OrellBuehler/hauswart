import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  createCostRequestSchema,
  moveCostsToBookRequestSchema,
  updateCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import {
  createFuelLogRequestSchema,
  updateFuelLogRequestSchema,
} from "#lib/api/schemas/fuel-logs.ts";
import { createSettlementRequestSchema } from "#lib/api/schemas/settlements.ts";
import { costEntryShares } from "#lib/server/db.ts";
import {
  createFuelLog,
  updateFuelLog,
} from "#lib/server/vehicles/fuel-logs.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import { failure, fieldErrors, makeVehicle } from "#lib/testing/vehicles.ts";
import { costBalances, dashboardBalances } from "./balances";
import { listCostBooks } from "./books";
import { createCost, getCost, recordCost, updateCost } from "./costs";
import { moveCostsToBook } from "./move";
import { createSettlement } from "./settlements";
import { costsSummary } from "./summary";

describe("a custom split entered as amounts", () => {
  const test = useTestDB();
  useTestFilesDir();
  const ctx = () => ctxAt(test.db);

  async function world() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const book = (name: string) => {
      const found = listCostBooks(
        ctx(),
        { includeArchived: true },
        { limit: 50 },
      ).items.find((b) => b.name === name);
      if (!found) throw new Error(`no book ${name}`);
      return found;
    };
    /** 1000.00 paid by Anna: Anna bears 333.33, Ben 666.67 (the basis points alone would say 333.30 and 666.70). */
    const thirds = (over: Record<string, unknown> = {}) =>
      createCost(
        ctx(),
        createCostRequestSchema.parse({
          title: "Ferienwohnung",
          amountMinor: 100000,
          category: "travel",
          date: "2026-06-10",
          paidByUserId: anna.id,
          splitMode: "custom",
          shareAmounts: [
            { userId: anna.id, amountMinor: 33333 },
            { userId: ben.id, amountMinor: 66667 },
          ],
          ...over,
        }),
        anna.id,
      );
    const patch = (id: string, body: Record<string, unknown>) =>
      updateCost(ctx(), id, updateCostRequestSchema.parse(body));
    const parts = (c: { shares: { userId: string; amountMinor: number }[] }) =>
      Object.fromEntries(c.shares.map((s) => [s.userId, s.amountMinor]));
    const bps = (c: { shares: { userId: string; shareBps: number }[] }) =>
      Object.fromEntries(c.shares.map((s) => [s.userId, s.shareBps]));
    const stored = (entryId: string) =>
      Object.fromEntries(
        test.db
          .select()
          .from(costEntryShares)
          .where(eq(costEntryShares.entryId, entryId))
          .all()
          .map((r) => [r.userId, r.shareMinor]),
      );
    return { anna, ben, book, thirds, patch, parts, bps, stored };
  }

  describe("booking", () => {
    it("keeps the exact parts and derives basis points that add up to 10000", async () => {
      const { anna, ben, thirds, parts, bps, stored } = await world();
      const c = thirds();
      expect(c.splitMode).toBe("custom");
      expect(c.customSplitBy).toBe("amount");
      expect(parts(c)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
      expect(bps(c)).toEqual({ [anna.id]: 3333, [ben.id]: 6667 });
      expect(stored(c.id)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
      expect(getCost(ctx(), c.id)).toEqual(c);
    });

    it("takes the same positive amounts for a refund and gives the parts the entry's sign", async () => {
      const { anna, ben, thirds, parts, stored } = await world();
      const refund = thirds({ amountMinor: -100000 });
      expect(parts(refund)).toEqual({ [anna.id]: -33333, [ben.id]: -66667 });
      expect(stored(refund.id)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
    });

    it("gives one cent of a large amount at least one basis point", async () => {
      const { anna, ben, thirds, parts, bps } = await world();
      const c = thirds({
        amountMinor: 100_000_000,
        shareAmounts: [
          { userId: anna.id, amountMinor: 1 },
          { userId: ben.id, amountMinor: 99_999_999 },
        ],
      });
      expect(parts(c)).toEqual({ [anna.id]: 1, [ben.id]: 99_999_999 });
      expect(bps(c)).toEqual({ [anna.id]: 1, [ben.id]: 9999 });
    });

    it("splits among three with a remainder exactly as entered", async () => {
      const { anna, ben, thirds, parts, bps } = await world();
      const carl = await createTestUser({ displayName: "Carl" });
      const c = thirds({
        shareAmounts: [
          { userId: anna.id, amountMinor: 33333 },
          { userId: ben.id, amountMinor: 33333 },
          { userId: carl.id, amountMinor: 33334 },
        ],
      });
      expect(parts(c)).toEqual({
        [anna.id]: 33333,
        [ben.id]: 33333,
        [carl.id]: 33334,
      });
      expect(bps(c)).toEqual({
        [anna.id]: 3333,
        [ben.id]: 3333,
        [carl.id]: 3334,
      });
    });

    it("lets a person who bears nothing be left out", async () => {
      const { anna, ben, thirds, parts } = await world();
      const c = thirds({
        shareAmounts: [{ userId: ben.id, amountMinor: 100000 }],
      });
      expect(parts(c)).toEqual({ [ben.id]: 100000 });
      expect(c.shares.map((s) => s.shareBps)).toEqual([10000]);
      expect(anna.id).toBeTruthy();
    });

    it("says percent for shares in basis points and nothing for other splits", async () => {
      const { anna, ben, thirds } = await world();
      expect(
        thirds({
          shareAmounts: undefined,
          shares: [
            { userId: anna.id, shareBps: 3333 },
            { userId: ben.id, shareBps: 6667 },
          ],
        }).customSplitBy,
      ).toBe("percent");
      expect(
        thirds({ splitMode: "equal", shareAmounts: undefined }).customSplitBy,
      ).toBeNull();
      expect(
        thirds({ splitMode: "none", shareAmounts: undefined }).customSplitBy,
      ).toBeNull();
    });

    it.each([
      {
        name: "amounts below the amount",
        over: (a: string, b: string) => ({
          shareAmounts: [
            { userId: a, amountMinor: 33333 },
            { userId: b, amountMinor: 66666 },
          ],
        }),
        field: "shareAmounts",
        message:
          /add up to the amount of the entry \(100000 minor units\), got 99999/,
      },
      {
        name: "amounts above the amount",
        over: (a: string, b: string) => ({
          shareAmounts: [
            { userId: a, amountMinor: 50000 },
            { userId: b, amountMinor: 50001 },
          ],
        }),
        field: "shareAmounts",
        message: /add up/,
      },
      {
        name: "a refund whose amounts add up to its signed value",
        over: (a: string, b: string) => ({
          amountMinor: -100,
          shareAmounts: [
            { userId: a, amountMinor: 50 },
            { userId: b, amountMinor: 49 },
          ],
        }),
        field: "shareAmounts",
        message: /add up/,
      },
      {
        name: "somebody who is not a member",
        over: (a: string) => ({
          shareAmounts: [
            { userId: a, amountMinor: 50000 },
            { userId: "nobody-here", amountMinor: 50000 },
          ],
        }),
        field: "shareAmounts",
        message: /not a member/,
      },
      {
        name: "the same person twice",
        over: (a: string) => ({
          shareAmounts: [
            { userId: a, amountMinor: 50000 },
            { userId: a, amountMinor: 50000 },
          ],
        }),
        field: "shareAmounts",
        message: /twice/,
      },
      {
        name: "shares and share amounts together",
        over: (a: string, b: string) => ({
          shares: [
            { userId: a, shareBps: 5000 },
            { userId: b, shareBps: 5000 },
          ],
        }),
        field: "shareAmounts",
        message: /either shares or share amounts/,
      },
      {
        name: "share amounts for an equal split",
        over: () => ({ splitMode: "equal" }),
        field: "shareAmounts",
        message: /only allowed for a custom split/,
      },
      {
        name: "share amounts for the book's own split",
        over: () => ({ splitMode: undefined }),
        field: "shareAmounts",
        message: /only allowed for a custom split/,
      },
      {
        name: "share amounts with participants",
        over: (a: string) => ({ participantIds: [a] }),
        field: "participantIds",
        message: /only allowed for an equal split/,
      },
      {
        name: "a custom split with neither",
        over: () => ({ shareAmounts: undefined }),
        field: "shares",
        message: /Shares or share amounts are required/,
      },
    ])("refuses $name", async ({ over, field, message }) => {
      const { anna, ben, thirds } = await world();
      const err = await failure(() => thirds(over(anna.id, ben.id)));
      expect(err.code).toBe("invalid_request");
      expect(fieldErrors(err, field).join(" ")).toMatch(message);
    });

    it("refuses an amount of zero or less at the schema already", async () => {
      const { anna } = await world();
      for (const amountMinor of [0, -1, 1.5]) {
        expect(
          createCostRequestSchema.safeParse({
            title: "x",
            amountMinor: 100,
            category: "other",
            splitMode: "custom",
            shareAmounts: [{ userId: anna.id, amountMinor }],
          }).success,
        ).toBe(false);
      }
    });

    it("checks the amounts in the service too, for callers that skip the schema", async () => {
      const { anna, ben } = await world();
      const err = await failure(() =>
        createCost(
          ctx(),
          {
            ...createCostRequestSchema.parse({
              title: "x",
              amountMinor: 100,
              category: "other",
              splitMode: "custom",
            }),
            shareAmounts: [
              { userId: anna.id, amountMinor: 101 },
              { userId: ben.id, amountMinor: -1 },
            ],
          },
          anna.id,
        ),
      );
      expect(fieldErrors(err, "shareAmounts").join(" ")).toMatch(/positive/);
    });
  });

  describe("changing an entry", () => {
    it("replaces a split in percent with amounts, checked against the amount the entry keeps", async () => {
      const { anna, ben, thirds, patch, parts } = await world();
      const c = thirds({
        shareAmounts: undefined,
        shares: [
          { userId: anna.id, shareBps: 5000 },
          { userId: ben.id, shareBps: 5000 },
        ],
      });
      expect(c.customSplitBy).toBe("percent");
      const err = await failure(() =>
        patch(c.id, {
          shareAmounts: [{ userId: anna.id, amountMinor: 99999 }],
        }),
      );
      expect(fieldErrors(err, "shareAmounts").join(" ")).toMatch(/add up/);
      const u = patch(c.id, {
        title: "Neu",
        shareAmounts: [
          { userId: anna.id, amountMinor: 25001 },
          { userId: ben.id, amountMinor: 74999 },
        ],
      });
      expect(u.customSplitBy).toBe("amount");
      expect(u.title).toBe("Neu");
      expect(parts(u)).toEqual({ [anna.id]: 25001, [ben.id]: 74999 });
    });

    it("checks share amounts against the new amount when both change together", async () => {
      const { anna, ben, thirds, patch, parts } = await world();
      const c = thirds();
      expect(
        fieldErrors(
          await failure(() =>
            patch(c.id, {
              amountMinor: 120000,
              shareAmounts: [
                { userId: anna.id, amountMinor: 33333 },
                { userId: ben.id, amountMinor: 66667 },
              ],
            }),
          ),
          "shareAmounts",
        ),
      ).toHaveLength(1);
      const u = patch(c.id, {
        amountMinor: 120000,
        shareAmounts: [
          { userId: anna.id, amountMinor: 40000 },
          { userId: ben.id, amountMinor: 80000 },
        ],
      });
      expect(u.customSplitBy).toBe("amount");
      expect(parts(u)).toEqual({ [anna.id]: 40000, [ben.id]: 80000 });
    });

    it("turns another split into a custom one with amounts, and refuses amounts without custom", async () => {
      const { anna, ben, thirds, patch, parts } = await world();
      const c = thirds({ splitMode: "equal", shareAmounts: undefined });
      const amounts = [
        { userId: anna.id, amountMinor: 10000 },
        { userId: ben.id, amountMinor: 90000 },
      ];
      expect(
        fieldErrors(
          await failure(() => patch(c.id, { shareAmounts: amounts })),
          "shareAmounts",
        ).join(" "),
      ).toMatch(/only allowed for a custom split/);
      expect(
        fieldErrors(
          await failure(() =>
            patch(c.id, { splitMode: "ownership", shareAmounts: amounts }),
          ),
          "shareAmounts",
        ),
      ).toHaveLength(1);
      expect(
        fieldErrors(
          await failure(() => patch(c.id, { splitMode: "custom" })),
          "shares",
        ).join(" "),
      ).toMatch(/Shares or share amounts are required/);
      expect(
        fieldErrors(
          await failure(() =>
            patch(c.id, {
              splitMode: "custom",
              shareAmounts: amounts,
              shares: [{ userId: anna.id, shareBps: 10000 }],
            }),
          ),
          "shareAmounts",
        ).join(" "),
      ).toMatch(/either shares or share amounts/);
      const u = patch(c.id, { splitMode: "custom", shareAmounts: amounts });
      expect(u.customSplitBy).toBe("amount");
      expect(parts(u)).toEqual({ [anna.id]: 10000, [ben.id]: 90000 });
    });

    it("drops the amounts when the amount changes without new ones, and keeps the frozen basis points", async () => {
      const { anna, ben, thirds, patch, parts, bps, stored } = await world();
      const c = thirds();
      const u = patch(c.id, { amountMinor: 120000 });
      expect(u.splitMode).toBe("custom");
      expect(u.customSplitBy).toBe("percent");
      expect(bps(u)).toEqual({ [anna.id]: 3333, [ben.id]: 6667 });
      // 120000 by 3333 / 6667
      expect(parts(u)).toEqual({ [anna.id]: 39996, [ben.id]: 80004 });
      expect(stored(c.id)).toEqual({ [anna.id]: null, [ben.id]: null });
      // going back to the first amount does not bring them back
      expect(patch(c.id, { amountMinor: 100000 }).customSplitBy).toBe(
        "percent",
      );
    });

    it("keeps the amounts when the same amount is sent again, with the other sign, or other fields change", async () => {
      const { anna, ben, thirds, patch, parts } = await world();
      const c = thirds();
      for (const body of [
        { amountMinor: 100000 },
        { title: "Anders", notes: "Belege im Ordner" },
        { paidByUserId: ben.id },
        { splitMode: "custom" },
        { category: "leisure" },
      ]) {
        const u = patch(c.id, body);
        expect(u.customSplitBy).toBe("amount");
        expect(parts(u)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
      }
      const refund = patch(c.id, { amountMinor: -100000 });
      expect(refund.customSplitBy).toBe("amount");
      expect(parts(refund)).toEqual({ [anna.id]: -33333, [ben.id]: -66667 });
    });

    it("clears the amounts when shares in basis points or another split replace them", async () => {
      const { anna, ben, thirds, patch, parts, stored } = await world();
      const c = thirds();
      const percent = patch(c.id, {
        shares: [
          { userId: anna.id, shareBps: 2500 },
          { userId: ben.id, shareBps: 7500 },
        ],
      });
      expect(percent.customSplitBy).toBe("percent");
      expect(parts(percent)).toEqual({ [anna.id]: 25000, [ben.id]: 75000 });
      expect(stored(c.id)).toEqual({ [anna.id]: null, [ben.id]: null });

      const d = thirds();
      const equal = patch(d.id, { splitMode: "equal" });
      expect(equal.customSplitBy).toBeNull();
      expect(parts(equal)).toEqual({ [anna.id]: 50000, [ben.id]: 50000 });
      expect(Object.values(stored(d.id))).toEqual([null, null]);

      const e = thirds();
      const narrowed = patch(e.id, {
        splitMode: "equal",
        participantIds: [ben.id],
      });
      expect(parts(narrowed)).toEqual({ [ben.id]: 100000 });
      expect(Object.values(stored(e.id))).toEqual([null]);
    });

    it("accepts the shares it answered with sent back, as a split in percent that replaces the amounts", async () => {
      const { anna, ben, thirds, patch, parts } = await world();
      const c = thirds();
      const echoed = patch(c.id, {
        shares: c.shares.map(({ userId, shareBps }) => ({ userId, shareBps })),
      });
      expect(echoed.customSplitBy).toBe("percent");
      expect(parts(echoed)).toEqual({ [anna.id]: 33330, [ben.id]: 66670 });
    });

    it("keeps the amounts when only the currency changes, and drops them when the minor amount changes with it", async () => {
      const { anna, ben, thirds, patch, parts, stored } = await world();
      const relabelled = patch(thirds().id, { currency: "JPY" });
      expect(relabelled.currency).toBe("JPY");
      expect(relabelled.customSplitBy).toBe("amount");
      expect(parts(relabelled)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });

      const c = thirds();
      const converted = patch(c.id, { currency: "JPY", amountMinor: 1600 });
      expect(converted.customSplitBy).toBe("percent");
      // 1600 by 3333 / 6667
      expect(parts(converted)).toEqual({ [anna.id]: 533, [ben.id]: 1067 });
      expect(stored(c.id)).toEqual({ [anna.id]: null, [ben.id]: null });
    });

    it("refuses participants next to share amounts, as next to shares", async () => {
      const { anna, ben, thirds, patch } = await world();
      const c = thirds();
      const amounts = [
        { userId: anna.id, amountMinor: 50000 },
        { userId: ben.id, amountMinor: 50000 },
      ];
      for (const body of [
        { shareAmounts: amounts, participantIds: [anna.id] },
        {
          splitMode: "custom",
          shareAmounts: amounts,
          participantIds: [anna.id, ben.id],
        },
      ]) {
        const err = await failure(() => patch(c.id, body));
        expect(fieldErrors(err, "participantIds").join(" ")).toMatch(
          /only allowed for an equal split/,
        );
      }
      expect(getCost(ctx(), c.id).customSplitBy).toBe("amount");
    });

    it("keeps the amounts when the entry moves to another book, one by one or many at once", async () => {
      const { anna, ben, book, thirds, patch, parts } = await world();
      const one = thirds();
      const moved = patch(one.id, { bookId: book("Haushalt").id });
      expect(moved.bookName).toBe("Haushalt");
      expect(moved.customSplitBy).toBe("amount");
      expect(parts(moved)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });

      const two = thirds();
      expect(
        moveCostsToBook(
          ctx(),
          moveCostsToBookRequestSchema.parse({
            bookId: book("Auto").id,
            ids: [one.id, two.id],
          }),
        ).moved,
      ).toBe(2);
      for (const id of [one.id, two.id]) {
        const after = getCost(ctx(), id);
        expect(after.bookName).toBe("Auto");
        expect(after.customSplitBy).toBe("amount");
        expect(parts(after)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
      }
    });

    it("drops the amounts when the fuel log moves its entry's amount, and keeps them otherwise", async () => {
      const { anna, ben, patch, parts } = await world();
      const car = makeVehicle(test);
      const fill = createFuelLog(
        ctx(),
        car.id,
        createFuelLogRequestSchema.parse({
          date: "2026-06-01",
          odometer: 80_000,
          quantity: 40,
          amountMinor: 7_201,
        }),
        anna.id,
      );
      const entryId = fill.costEntryId as string;
      const split = patch(entryId, {
        splitMode: "custom",
        shareAmounts: [
          { userId: anna.id, amountMinor: 2_401 },
          { userId: ben.id, amountMinor: 4_800 },
        ],
      });
      expect(split.customSplitBy).toBe("amount");
      updateFuelLog(
        ctx(),
        fill.id,
        updateFuelLogRequestSchema.parse({ station: "Muster Tankstelle" }),
        anna.id,
      );
      expect(parts(getCost(ctx(), entryId))).toEqual({
        [anna.id]: 2_401,
        [ben.id]: 4_800,
      });
      updateFuelLog(
        ctx(),
        fill.id,
        updateFuelLogRequestSchema.parse({ amountMinor: 8_000 }),
        anna.id,
      );
      const after = getCost(ctx(), entryId);
      expect(after.amountMinor).toBe(8_000);
      expect(after.splitMode).toBe("custom");
      expect(after.customSplitBy).toBe("percent");
      expect(after.shares.reduce((a, s) => a + s.amountMinor, 0)).toBe(8_000);
    });
  });

  describe("the numbers", () => {
    it("adds up the exact parts in the balances, the summary, its settlement and the dashboard", async () => {
      const { anna, ben, thirds } = await world();
      thirds();
      const balances = costBalances(ctx());
      const byUser = Object.fromEntries(
        balances.people.map((p) => [p.userId, p]),
      );
      // With the basis points alone Ben would owe 666.70.
      expect(byUser[anna.id]).toMatchObject({
        paidMinor: 100000,
        shareMinor: 33333,
        balanceMinor: 66667,
      });
      expect(byUser[ben.id]).toMatchObject({
        paidMinor: 0,
        shareMinor: 66667,
        balanceMinor: -66667,
      });
      expect(balances.suggestedPayments).toMatchObject([
        { fromUserId: ben.id, toUserId: anna.id, amountMinor: 66667 },
      ]);

      const summary = costsSummary(ctx(), 2026);
      expect(
        Object.fromEntries(summary.people.map((p) => [p.userId, p.shareMinor])),
      ).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
      expect(summary.settlement).toMatchObject([
        { fromUserId: ben.id, toUserId: anna.id, amountMinor: 66667 },
      ]);

      expect(dashboardBalances(ctx(), ben.id)).toMatchObject({
        myBalanceMinor: -66667,
        suggestedPayments: [{ amountMinor: 66667 }],
      });

      // Paying exactly what the entry says leaves nobody owing a cent.
      createSettlement(
        ctx(),
        createSettlementRequestSchema.parse({
          fromUserId: ben.id,
          toUserId: anna.id,
          amountMinor: 66667,
        }),
        ben.id,
      );
      const square = costBalances(ctx());
      expect(square.people.map((p) => p.balanceMinor)).toEqual([0, 0]);
      expect(square.suggestedPayments).toEqual([]);
    });

    it("counts a refund entered as amounts with the entry's sign", async () => {
      const { anna, ben, thirds } = await world();
      // Ben got 1000.00 back; Anna's part of it is 333.33.
      thirds({ amountMinor: -100000, paidByUserId: ben.id });
      const balances = costBalances(ctx());
      const byUser = Object.fromEntries(
        balances.people.map((p) => [p.userId, p]),
      );
      expect(byUser[anna.id]).toMatchObject({
        paidMinor: 0,
        shareMinor: -33333,
        balanceMinor: 33333,
      });
      expect(byUser[ben.id]).toMatchObject({
        paidMinor: -100000,
        shareMinor: -66667,
        balanceMinor: -33333,
      });
      const summary = costsSummary(ctx(), 2026);
      expect(summary.settlement).toMatchObject([
        { fromUserId: ben.id, toUserId: anna.id, amountMinor: 33333 },
      ]);
    });

    it("splits by the frozen basis points once the amounts are dropped", async () => {
      const { anna, ben, thirds, patch } = await world();
      const c = thirds();
      patch(c.id, { amountMinor: 120000 });
      // 3333 / 6667 of 1200.00, not the 400.00 / 800.00 the dropped amounts stood for
      const shareOf = () =>
        Object.fromEntries(
          costBalances(ctx()).people.map((p) => [p.userId, p.shareMinor]),
        );
      expect(shareOf()).toEqual({ [anna.id]: 39996, [ben.id]: 80004 });
      expect(
        Object.fromEntries(
          costsSummary(ctx(), 2026).people.map((p) => [
            p.userId,
            p.balanceMinor,
          ]),
        ),
      ).toEqual({ [anna.id]: 80004, [ben.id]: -80004 });
    });

    it("books twenty people, most of them with a minimum basis point, by their exact amounts", async () => {
      const { anna, ben } = await world();
      const others = [];
      for (let i = 0; i < 18; i++) {
        others.push(await createTestUser({ displayName: `Person ${i + 1}` }));
      }
      const everybody = [anna, ben, ...others];
      // Eighteen people with a cent or two of 100'000.00, two with the rest.
      const small = others.map((p, i) => ({
        userId: p.id,
        amountMinor: 1 + (i % 2),
      }));
      const rest = 10_000_000 - small.reduce((a, s) => a + s.amountMinor, 0);
      const c = createCost(
        ctx(),
        createCostRequestSchema.parse({
          title: "Vereinsfest",
          amountMinor: 10_000_000,
          category: "leisure",
          date: "2026-06-10",
          paidByUserId: anna.id,
          splitMode: "custom",
          shareAmounts: [
            { userId: anna.id, amountMinor: rest - 4_000_000 },
            { userId: ben.id, amountMinor: 4_000_000 },
            ...small,
          ],
        }),
        anna.id,
      );
      expect(c.customSplitBy).toBe("amount");
      expect(c.shares).toHaveLength(20);
      const byUser = new Map(c.shares.map((s) => [s.userId, s]));
      for (const s of small) {
        expect(byUser.get(s.userId)).toMatchObject({
          shareBps: 1,
          amountMinor: s.amountMinor,
        });
      }
      expect(c.shares.reduce((a, s) => a + s.shareBps, 0)).toBe(10000);
      expect(byUser.get(ben.id)?.shareBps).toBe(3993);
      expect(byUser.get(anna.id)?.shareBps).toBe(5989);
      const balances = costBalances(ctx());
      expect(balances.people.reduce((a, p) => a + p.shareMinor, 0)).toBe(
        10_000_000,
      );
      expect(balances.people.find((p) => p.userId === ben.id)?.shareMinor).toBe(
        4_000_000,
      );
      expect(everybody).toHaveLength(20);
    });

    it("counts a book's balance from the exact parts too", async () => {
      const { anna, ben, book, thirds } = await world();
      thirds({ bookId: book("Haushalt").id });
      const one = costBalances(ctx(), { bookId: book("Haushalt").id });
      expect(
        Object.fromEntries(one.people.map((p) => [p.userId, p.balanceMinor])),
      ).toEqual({ [anna.id]: 66667, [ben.id]: -66667 });
    });
  });

  describe("a retried booking", () => {
    it("answers with the first entry for the same amounts, and refuses other amounts with idempotency_key_reused", async () => {
      const { anna, ben, parts } = await world();
      const body = (a: number, b: number) =>
        createCostRequestSchema.parse({
          title: "Ferienwohnung",
          amountMinor: 100000,
          category: "travel",
          date: "2026-06-10",
          paidByUserId: anna.id,
          splitMode: "custom",
          shareAmounts: [
            { userId: anna.id, amountMinor: a },
            { userId: ben.id, amountMinor: b },
          ],
          idempotencyKey: "split-retry-0001",
        });
      const first = recordCost(ctx(), body(33333, 66667), anna.id);
      expect(first.replayed).toBe(false);
      const same = recordCost(ctx(), body(33333, 66667), anna.id);
      expect(same).toEqual({ cost: first.cost, replayed: true });
      let refused: unknown;
      try {
        recordCost(ctx(), body(50000, 50000), anna.id);
      } catch (err) {
        refused = err;
      }
      expect(refused).toMatchObject({
        code: "conflict",
        details: { code: "idempotency_key_reused" },
      });
      expect(parts(getCost(ctx(), first.cost.id))).toEqual({
        [anna.id]: 33333,
        [ben.id]: 66667,
      });
    });
  });
});
