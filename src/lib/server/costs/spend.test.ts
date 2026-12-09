import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import { createCostBudgetRequestSchema } from "#lib/api/schemas/cost-budgets.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { createDefectRequestSchema } from "#lib/api/schemas/defects.ts";
import { createRoomRequestSchema } from "#lib/api/schemas/rooms.ts";
import { createDefect, getDefect } from "#lib/server/defects/defects.ts";
import { createRoom } from "#lib/server/rooms/rooms.ts";
import { vehicleStats } from "#lib/server/vehicles/stats.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { makeVehicle } from "#lib/testing/vehicles.ts";
import { createCostBook } from "./books";
import { costBudgetStatus, createCostBudget } from "./budgets";
import { createCost } from "./costs";

type Fields = Record<string, unknown>;

describe("what the household spent: conversions and group books", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const entry = (over: Fields = {}) =>
    createCost(
      ctx(),
      createCostRequestSchema.parse({
        title: "Einkauf",
        amountMinor: 10000,
        category: "groceries",
        date: "2026-06-10",
        splitMode: "none",
        ...over,
      }),
      null,
    );
  const budget = (over: Fields = {}) =>
    createCostBudget(
      ctx(),
      createCostBudgetRequestSchema.parse({
        category: "groceries",
        period: "month",
        amountMinor: 50000,
        ...over,
      }),
    );
  const spent = () =>
    costBudgetStatus(ctx(), { year: 2026, month: 6 }).items[0]!;

  async function weekend() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const group = createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({
        name: "Skiweekend",
        participants: [
          { userId: anna.id },
          { userId: ben.id },
          { name: "Carla" },
          { name: "Dario" },
        ],
      }),
    );
    return { anna, ben, group };
  }

  describe("budgets", () => {
    it("measures an entry in another currency by its frozen conversion, and leaves one without out", () => {
      budget();
      entry({ currency: "EUR", exchangeRate: "0.9432" });
      entry({ currency: "EUR", amountMinor: 5000 });
      entry({ amountMinor: 700 });
      expect(spent()).toMatchObject({ spentMinor: 10132, entryCount: 2 });
    });

    it("measures a group book's entry by what the household's members bear", async () => {
      const { anna, group } = await weekend();
      budget();
      // 100.00 among four people: the two members bear 50.00.
      entry({
        bookId: group.id,
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      // The two people outside the household bear all of it: nothing for the household.
      entry({
        bookId: group.id,
        splitMode: "equal",
        outsideParticipantIds: group.participants
          .filter((p) => p.outside)
          .map((p) => p.id),
        participantIds: [anna.id],
        amountMinor: 3000,
      });
      expect(spent().spentMinor).toBe(5000 + 1000);
      expect(spent().entryCount).toBe(2);
    });

    it("measures a converted group entry by the converted parts of the members", async () => {
      const { group } = await weekend();
      budget();
      entry({
        bookId: group.id,
        splitMode: "equal",
        currency: "EUR",
        exchangeRate: "0.9432",
      });
      // 94.32 CHF among four: 23.58 each, 47.16 for the two members.
      expect(spent().spentMinor).toBe(4716);
    });
  });

  describe("the costs of a defect", () => {
    it("adds the converted amount of an entry, leaves one without conversion out, and counts both", async () => {
      await createTestUser({ displayName: "Anna" });
      const room = createRoom(
        ctx(),
        createRoomRequestSchema.parse({ name: "Küche" }),
      );
      const defect = await createDefect(
        ctx(),
        createDefectRequestSchema.parse({
          title: "Wasserhahn",
          roomId: room.id,
        }),
        null,
      );
      entry({ defectId: defect.id, amountMinor: 20000 });
      entry({ defectId: defect.id, currency: "EUR", exchangeRate: "0.9432" });
      entry({ defectId: defect.id, currency: "EUR", amountMinor: 999 });
      expect(getDefect(ctx(), defect.id).costs).toEqual({
        totalMinor: 29432,
        count: 3,
      });
    });

    it("leaves a group book's entry out of the sum, counts it", async () => {
      const { group, anna } = await weekend();
      const room = createRoom(
        ctx(),
        createRoomRequestSchema.parse({ name: "Küche" }),
      );
      const defect = await createDefect(
        ctx(),
        createDefectRequestSchema.parse({
          title: "Wasserhahn",
          roomId: room.id,
        }),
        anna.id,
      );
      entry({ defectId: defect.id, amountMinor: 20000 });
      entry({
        defectId: defect.id,
        bookId: group.id,
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      expect(getDefect(ctx(), defect.id).costs).toEqual({
        totalMinor: 20000,
        count: 2,
      });
    });
  });

  describe("vehicle statistics", () => {
    it("counts converted entries and the members' parts of group entries", async () => {
      const { group } = await weekend();
      const car = makeVehicle(test);
      const stats = () => vehicleStats(ctx(), car.id, 2026);
      entry({ assetId: car.id, category: "repair", amountMinor: 20000 });
      entry({
        assetId: car.id,
        category: "repair",
        currency: "EUR",
        exchangeRate: "0.9432",
      });
      entry({
        assetId: car.id,
        category: "repair",
        currency: "EUR",
        amountMinor: 700,
      });
      entry({
        assetId: car.id,
        category: "fuel",
        bookId: group.id,
        splitMode: "equal",
      });
      const s = await stats();
      expect(s.costs).toMatchObject({
        currency: "CHF",
        totalMinor: 20000 + 9432 + 5000,
        count: 3,
        otherCurrencyCount: 1,
      });
      expect(s.costs.byCategory).toEqual([
        { category: "repair", totalMinor: 29432, count: 2 },
        { category: "fuel", totalMinor: 5000, count: 1 },
      ]);
    });
  });
});
