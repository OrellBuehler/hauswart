import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import { createCostBudgetRequestSchema } from "#lib/api/schemas/cost-budgets.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { createDefectRequestSchema } from "#lib/api/schemas/defects.ts";
import { createRoomRequestSchema } from "#lib/api/schemas/rooms.ts";
import { createServiceLogRequestSchema } from "#lib/api/schemas/service-log.ts";
import {
  createDefect,
  getDefect,
  listDefects,
} from "#lib/server/defects/defects.ts";
import { createRoom } from "#lib/server/rooms/rooms.ts";
import {
  createEntry,
  getEntry,
  listServiceLog,
} from "#lib/server/service-log/service-log.ts";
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

    const defectOf = async (createdBy: string | null = null) => {
      const room = createRoom(
        ctx(),
        createRoomRequestSchema.parse({ name: "Küche" }),
      );
      return createDefect(
        ctx(),
        createDefectRequestSchema.parse({
          title: "Wasserhahn",
          roomId: room.id,
        }),
        createdBy,
      );
    };
    const costsInList = (id: string) =>
      listDefects(ctx(), {}, { limit: 50 }).items.find((d) => d.id === id)!
        .costs;

    it("adds what the members bear of a group book's entry to the sum, and counts the entry", async () => {
      const { group, anna } = await weekend();
      const defect = await defectOf(anna.id);
      entry({ defectId: defect.id, amountMinor: 20000 });
      // 100.00 among four people: the two members bear 50.00.
      entry({
        defectId: defect.id,
        bookId: group.id,
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      const expected = { totalMinor: 25000, count: 2 };
      expect(getDefect(ctx(), defect.id).costs).toEqual(expected);
      expect(costsInList(defect.id)).toEqual(expected);
    });

    it("shows a cost that is only in a group book as the members' part, never as a count without a sum", async () => {
      const { group, anna } = await weekend();
      const defect = await defectOf(anna.id);
      entry({
        defectId: defect.id,
        bookId: group.id,
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      expect(getDefect(ctx(), defect.id).costs).toEqual({
        totalMinor: 5000,
        count: 1,
      });
      // What the people outside the household bear is not the household's: nothing to add, the entry is still there.
      const other = await defectOf(anna.id);
      entry({
        defectId: other.id,
        bookId: group.id,
        splitMode: "equal",
        outsideParticipantIds: group.participants
          .filter((p) => p.outside)
          .map((p) => p.id),
        participantIds: [anna.id],
        amountMinor: 3000,
      });
      // Anna bears a third of 30.00.
      expect(getDefect(ctx(), other.id).costs).toEqual({
        totalMinor: 1000,
        count: 1,
      });
    });

    it("counts a converted group entry by the converted parts of the members, nets a refund, leaves one without conversion out of the sum", async () => {
      const { group, anna } = await weekend();
      const defect = await defectOf(anna.id);
      const inGroup = (over: Fields = {}) =>
        entry({
          defectId: defect.id,
          bookId: group.id,
          splitMode: "equal",
          paidByUserId: anna.id,
          ...over,
        });
      // 94.32 CHF among four people: 47.16 for the two members.
      inGroup({ currency: "EUR", exchangeRate: "0.9432" });
      // A refund of 40.00: minus 20.00 for the members.
      inGroup({ amountMinor: -4000 });
      // EUR without a conversion: no number in the household currency, but it is a cost of the defect.
      inGroup({ currency: "EUR", amountMinor: 999 });
      expect(getDefect(ctx(), defect.id).costs).toEqual({
        totalMinor: 4716 - 2000,
        count: 3,
      });
    });

    it("does the same for the costs of a service log entry, in the list and one by one", async () => {
      const { group, anna } = await weekend();
      const car = makeVehicle(test);
      const log = createEntry(
        ctx(),
        car.id,
        createServiceLogRequestSchema.parse({ title: "Service" }),
        anna.id,
      );
      entry({ serviceLogId: log.id, amountMinor: 20000 });
      entry({
        serviceLogId: log.id,
        bookId: group.id,
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      const expected = { totalMinor: 25000, count: 2 };
      expect(getEntry(ctx(), log.id).costs).toEqual(expected);
      expect(
        listServiceLog(ctx(), { assetId: car.id }, { limit: 50 }).items.find(
          (e) => e.id === log.id,
        )!.costs,
      ).toEqual(expected);
    });

    it("leaves the costs of other defects alone", async () => {
      const { group, anna } = await weekend();
      const one = await defectOf(anna.id);
      const two = await defectOf(anna.id);
      entry({
        defectId: one.id,
        bookId: group.id,
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      entry({ defectId: two.id, amountMinor: 700 });
      expect(costsInList(one.id)).toEqual({ totalMinor: 5000, count: 1 });
      expect(costsInList(two.id)).toEqual({ totalMinor: 700, count: 1 });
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

    it("counts a group book's entry in another currency without a conversion in otherCurrencyCount, as it does an ordinary one", async () => {
      const { group } = await weekend();
      const car = makeVehicle(test);
      entry({ assetId: car.id, category: "repair", currency: "EUR" });
      entry({
        assetId: car.id,
        category: "fuel",
        bookId: group.id,
        splitMode: "equal",
        currency: "EUR",
      });
      // The same entry with a conversion is counted by what the members bear of it, not left out.
      entry({
        assetId: car.id,
        category: "fuel",
        bookId: group.id,
        splitMode: "equal",
        currency: "EUR",
        exchangeRate: "0.9432",
      });
      const s = await vehicleStats(ctx(), car.id, 2026);
      expect(s.costs).toMatchObject({
        totalMinor: 4716,
        count: 1,
        otherCurrencyCount: 2,
      });
    });
  });
});
