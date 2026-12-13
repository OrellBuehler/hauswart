import { describe, expect, it } from "vitest";
import type { UserRole } from "#lib/api/enums.ts";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import {
  createSettlementRequestSchema,
  updateSettlementRequestSchema,
} from "#lib/api/schemas/settlements.ts";
import { createTestUser, type TestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { costBalances, dashboardBalances } from "./balances";
import { createCostBook } from "./books";
import { createCost } from "./costs";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import {
  canEditSettlement,
  createSettlement,
  deleteSettlement,
  getSettlement,
  mayRecordRequest,
  recordSettlement,
  updateSettlement,
  type SettlementCaller,
} from "./settlements";

type Fields = Record<string, unknown>;

describe("who may record, change and delete a payment", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const asCaller = (user: TestUser): SettlementCaller => ({
    id: user.id,
    role: user.role,
  });
  const record = (caller: SettlementCaller, over: Fields) =>
    recordSettlement(
      ctx(),
      createSettlementRequestSchema.parse({ amountMinor: 8000, ...over }),
      caller,
    ).settlement;
  const change = (caller: SettlementCaller, id: string, patch: Fields) =>
    updateSettlement(
      ctx(),
      id,
      updateSettlementRequestSchema.parse(patch),
      caller,
    );
  const attempt = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      const e = err as { code?: string; status?: number; details?: unknown };
      return { code: e.code, status: e.status, details: e.details };
    }
    return undefined;
  };
  const refused = {
    code: "forbidden",
    status: 403,
    details: { code: "settlement_receiver_only" },
  };

  async function household(adminRole: UserRole = "admin") {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const carl = await createTestUser({ displayName: "Carl" });
    const boss = await createTestUser({
      displayName: "Boss",
      role: adminRole,
    });
    const trip = createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({
        name: "Skiweekend",
        participants: [
          { userId: anna.id },
          { userId: ben.id },
          { userId: carl.id },
          { name: "Carla" },
        ],
      }),
    );
    const carla = trip.participants.find((p) => p.name === "Carla")!.id;
    return { anna, ben, carl, boss, trip, carla };
  }
  // "Ben owes Anna": the receiver is Anna.
  const owed = (a: TestUser, b: TestUser) => ({
    fromUserId: b.id,
    toUserId: a.id,
  });

  describe("record", () => {
    it("lets the receiving person record", async () => {
      const { anna, ben } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(s).toMatchObject({
        fromUserId: ben.id,
        toUserId: anna.id,
        createdBy: anna.id,
      });
    });

    it("refuses the person who paid, with 403 and a code that says why", async () => {
      const { anna, ben } = await household();
      expect(attempt(() => record(asCaller(ben), owed(anna, ben)))).toEqual(
        refused,
      );
    });

    it("refuses a member who is neither side", async () => {
      const { anna, ben, carl } = await household();
      expect(attempt(() => record(asCaller(carl), owed(anna, ben)))).toEqual(
        refused,
      );
    });

    it("lets an administrator record any payment, also one of two other people", async () => {
      const { anna, ben, boss } = await household();
      expect(record(asCaller(boss), owed(anna, ben))).toMatchObject({
        fromUserId: ben.id,
        toUserId: anna.id,
        createdBy: boss.id,
      });
    });

    it("lets any member record a payment to a person outside the household", async () => {
      const { anna, ben, carl, trip, carla } = await household();
      for (const who of [anna, ben, carl]) {
        const s = record(asCaller(who), {
          bookId: trip.id,
          fromUserId: ben.id,
          toParticipantId: carla,
        });
        expect(s).toMatchObject({ toOutside: true, toName: "Carla" });
      }
    });

    it("lets a member record what an outside person paid only to the receiving member", async () => {
      const { anna, ben, trip, carla } = await household();
      const payment = {
        bookId: trip.id,
        fromParticipantId: carla,
        toUserId: anna.id,
      };
      expect(record(asCaller(anna), payment)).toMatchObject({
        fromOutside: true,
        toUserId: anna.id,
      });
      expect(attempt(() => record(asCaller(ben), payment))).toEqual(refused);
    });

    it("refuses before it looks at the rest, but leaves the 400s of a request the caller may make", async () => {
      const { anna, ben, boss } = await household();
      expect(
        attempt(() =>
          record(asCaller(ben), { fromUserId: anna.id, toUserId: "missing" }),
        ),
      ).toEqual(refused);
      expect(
        attempt(() =>
          record(asCaller(ben), { fromUserId: ben.id, toUserId: ben.id }),
        )?.status,
      ).toBe(400);
      expect(
        attempt(() =>
          record(asCaller(boss), { fromUserId: anna.id, toUserId: "missing" }),
        )?.status,
      ).toBe(400);
    });

    it("checks the rule before it looks at the key", async () => {
      const { anna, ben } = await household();
      const body = { ...owed(anna, ben), idempotencyKey: "retry-key-1" };
      expect(record(asCaller(anna), body).id).toBeTruthy();
      expect(attempt(() => record(asCaller(ben), body))).toEqual(refused);
    });

    it("still replays the receiver's own retry", async () => {
      const { anna, ben } = await household();
      const body = createSettlementRequestSchema.parse({
        ...owed(anna, ben),
        amountMinor: 8000,
        idempotencyKey: "retry-key-2",
      });
      const first = recordSettlement(ctx(), body, asCaller(anna));
      const again = recordSettlement(ctx(), body, asCaller(anna));
      expect(first.replayed).toBe(false);
      expect(again).toMatchObject({
        replayed: true,
        settlement: { id: first.settlement.id },
      });
    });

    it("treats a member who is no administrator like any other member", async () => {
      const { anna, ben, boss } = await household("member");
      expect(attempt(() => record(asCaller(boss), owed(anna, ben)))).toEqual(
        refused,
      );
    });
  });

  describe("update", () => {
    it("lets the receiver correct amount, date and note", async () => {
      const { anna, ben } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(
        change(asCaller(anna), s.id, {
          amountMinor: 7000,
          note: "Twint",
          date: "2026-05-05",
        }),
      ).toMatchObject({ amountMinor: 7000, note: "Twint", date: "2026-05-05" });
    });

    it("refuses the person who paid, the creator included, and changes nothing", async () => {
      const { anna, ben } = await household();
      const s = createSettlement(
        ctx(),
        createSettlementRequestSchema.parse({
          ...owed(anna, ben),
          amountMinor: 8000,
        }),
        ben.id,
      );
      expect(
        attempt(() => change(asCaller(ben), s.id, { amountMinor: 1 })),
      ).toEqual(refused);
      expect(getSettlement(ctx(), s.id).amountMinor).toBe(8000);
    });

    it("refuses a bystander and lets an administrator correct the payment", async () => {
      const { anna, ben, carl, boss } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(
        attempt(() => change(asCaller(carl), s.id, { note: "x" })),
      ).toEqual(refused);
      expect(change(asCaller(boss), s.id, { note: "korrigiert" }).note).toBe(
        "korrigiert",
      );
    });

    it("refuses moving the payment to another receiver, also for its receiver", async () => {
      const { anna, ben, carl } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(
        attempt(() => change(asCaller(anna), s.id, { toUserId: carl.id })),
      ).toEqual(refused);
      expect(getSettlement(ctx(), s.id).toUserId).toBe(anna.id);
    });

    it("refuses taking over a payment by naming oneself the receiver", async () => {
      const { anna, ben, carl } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      // Carl is no receiver of it, so he fails on the payment as it is, not only as it would be.
      expect(
        attempt(() => change(asCaller(carl), s.id, { toUserId: carl.id })),
      ).toEqual(refused);
    });

    it("lets the receiver change who paid", async () => {
      const { anna, ben, carl } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(
        change(asCaller(anna), s.id, { fromUserId: carl.id }),
      ).toMatchObject({ fromUserId: carl.id, toUserId: anna.id });
    });

    it("lets an administrator move the receiver, and a member who is the receiver afterwards fails on the old one", async () => {
      const { anna, ben, carl, boss } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(change(asCaller(boss), s.id, { toUserId: carl.id }).toUserId).toBe(
        carl.id,
      );
      // Anna received it once, but it is Carl's now: she may no longer touch it.
      expect(
        attempt(() => change(asCaller(anna), s.id, { note: "x" })),
      ).toEqual(refused);
    });

    it("lets any member change a payment to a person outside the household, but not move it to another member", async () => {
      const { anna, ben, carl, trip, carla } = await household();
      const s = record(asCaller(anna), {
        bookId: trip.id,
        fromUserId: ben.id,
        toParticipantId: carla,
      });
      expect(change(asCaller(carl), s.id, { amountMinor: 100 })).toMatchObject({
        amountMinor: 100,
        toOutside: true,
      });
      // Carl may edit it while Carla receives; naming Anna the receiver would make it Anna's payment.
      expect(
        attempt(() => change(asCaller(carl), s.id, { toUserId: anna.id })),
      ).toEqual(refused);
      // Anna may not move it to Carl either, but she may move it to herself.
      expect(
        attempt(() => change(asCaller(anna), s.id, { toUserId: carl.id })),
      ).toEqual(refused);
      expect(change(asCaller(anna), s.id, { toUserId: anna.id })).toMatchObject(
        { toUserId: anna.id, toOutside: false },
      );
    });

    it("leaves the book rules to the 400s: an outside receiver needs the group book", async () => {
      const { anna, ben, trip, carla } = await household();
      const s = record(asCaller(anna), {
        bookId: trip.id,
        fromUserId: ben.id,
        toParticipantId: carla,
      });
      expect(
        attempt(() => change(asCaller(anna), s.id, { bookId: null }))?.status,
      ).toBe(400);
    });

    it("404s for an unknown payment before anything else", async () => {
      const { ben } = await household();
      expect(
        attempt(() => change(asCaller(ben), "missing", { note: "x" }))?.status,
      ).toBe(404);
    });
  });

  describe("delete", () => {
    it("lets the receiver delete", async () => {
      const { anna, ben } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      deleteSettlement(ctx(), s.id, asCaller(anna));
      expect(attempt(() => getSettlement(ctx(), s.id))?.code).toBe("not_found");
    });

    it("refuses the person who paid and a bystander", async () => {
      const { anna, ben, carl } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      expect(
        attempt(() => deleteSettlement(ctx(), s.id, asCaller(ben))),
      ).toEqual(refused);
      expect(
        attempt(() => deleteSettlement(ctx(), s.id, asCaller(carl))),
      ).toEqual(refused);
      expect(getSettlement(ctx(), s.id).id).toBe(s.id);
    });

    it("lets an administrator delete", async () => {
      const { anna, ben, boss } = await household();
      const s = record(asCaller(anna), owed(anna, ben));
      deleteSettlement(ctx(), s.id, asCaller(boss));
      expect(attempt(() => getSettlement(ctx(), s.id))?.code).toBe("not_found");
    });

    it("lets any member delete a payment to a person outside the household", async () => {
      const { anna, ben, carl, trip, carla } = await household();
      const s = record(asCaller(anna), {
        bookId: trip.id,
        fromUserId: ben.id,
        toParticipantId: carla,
      });
      deleteSettlement(ctx(), s.id, asCaller(carl));
      expect(attempt(() => getSettlement(ctx(), s.id))?.code).toBe("not_found");
    });

    it("404s for an unknown payment, whoever asks", async () => {
      const { ben } = await household();
      expect(
        attempt(() => deleteSettlement(ctx(), "missing", asCaller(ben)))?.code,
      ).toBe("not_found");
    });
  });

  describe("canEditSettlement", () => {
    it("is the same rule on a payment as it stands", async () => {
      const { anna, ben, carl, boss, trip, carla } = await household();
      const own = record(asCaller(anna), owed(anna, ben));
      const outside = record(asCaller(anna), {
        bookId: trip.id,
        fromUserId: ben.id,
        toParticipantId: carla,
      });
      expect(canEditSettlement(own, asCaller(anna))).toBe(true);
      expect(canEditSettlement(own, asCaller(ben))).toBe(false);
      expect(canEditSettlement(own, asCaller(carl))).toBe(false);
      expect(canEditSettlement(own, asCaller(boss))).toBe(true);
      expect(canEditSettlement(outside, asCaller(carl))).toBe(true);
      expect(canEditSettlement(outside, asCaller(ben))).toBe(true);
    });
  });
  describe("mayRecordRequest", () => {
    it("asks the rule of recordSettlement about the request's receiver, without throwing", async () => {
      const { anna, ben, carl, boss, trip, carla } = await household();
      const request = (over: Fields) =>
        createSettlementRequestSchema.parse({ amountMinor: 8000, ...over });
      const toAnna = request(owed(anna, ben));
      expect(mayRecordRequest(asCaller(anna), toAnna)).toBe(true);
      expect(mayRecordRequest(asCaller(ben), toAnna)).toBe(false);
      expect(mayRecordRequest(asCaller(carl), toAnna)).toBe(false);
      expect(mayRecordRequest(asCaller(boss), toAnna)).toBe(true);
      const toCarla = request({
        bookId: trip.id,
        fromUserId: ben.id,
        toParticipantId: carla,
      });
      expect(mayRecordRequest(asCaller(ben), toCarla)).toBe(true);
      expect(mayRecordRequest(asCaller(carl), toCarla)).toBe(true);
      const fromCarla = request({
        bookId: trip.id,
        fromParticipantId: carla,
        toUserId: ben.id,
      });
      expect(mayRecordRequest(asCaller(ben), fromCarla)).toBe(true);
      expect(mayRecordRequest(asCaller(carl), fromCarla)).toBe(false);
    });
  });

  describe("canRecord on the suggested payments", () => {
    const cost = (over: Fields) =>
      createCost(
        ctx(),
        createCostRequestSchema.parse({
          title: "Einkauf",
          category: "groceries",
          date: "2026-03-10",
          splitMode: "equal",
          ...over,
        }),
        null,
      );

    it("says it for the receiver, not for the one who pays, and always for an administrator", async () => {
      const { anna, ben, boss } = await household();
      cost({
        amountMinor: 10000,
        paidByUserId: anna.id,
        participantIds: [anna.id, ben.id],
      });
      const rows = (who: TestUser) =>
        costBalances(ctx(), {}, asCaller(who)).suggestedPayments.map((p) => ({
          from: p.fromName,
          to: p.toName,
          canRecord: p.canRecord,
        }));
      expect(rows(anna)).toEqual([
        { from: "Ben", to: "Anna", canRecord: true },
      ]);
      expect(rows(ben)).toEqual([
        { from: "Ben", to: "Anna", canRecord: false },
      ]);
      expect(rows(boss)).toEqual([
        { from: "Ben", to: "Anna", canRecord: true },
      ]);
      expect(
        costBalances(ctx(), {}, asCaller(ben)).suggestedTransfers?.[0],
      ).toMatchObject({ toName: "Anna", canRecord: false });
    });

    it("leaves it out where nobody asks", async () => {
      const { anna, ben } = await household();
      cost({
        amountMinor: 10000,
        paidByUserId: anna.id,
        participantIds: [anna.id, ben.id],
      });
      const [payment] = costBalances(ctx()).suggestedPayments;
      expect(payment).toBeDefined();
      expect(payment).not.toHaveProperty("canRecord");
    });

    it("says yes to every member for a receiver outside the household", async () => {
      const { anna, ben, carl, trip, carla } = await household();
      cost({
        bookId: trip.id,
        amountMinor: 9000,
        paidByParticipantId: carla,
        participantIds: [anna.id, ben.id],
        outsideParticipantIds: [carla],
      });
      for (const who of [anna, ben, carl]) {
        const transfers =
          costBalances(ctx(), { bookId: trip.id }, asCaller(who))
            .suggestedTransfers ?? [];
        const toCarla = transfers.filter((t) => t.toOutside);
        expect(toCarla.length).toBeGreaterThan(0);
        expect(toCarla.every((t) => t.canRecord === true)).toBe(true);
      }
      // What Carla owes a member is that member's to confirm.
      const owing = costBalances(
        ctx(),
        { bookId: trip.id },
        asCaller(ben),
      ).suggestedTransfers?.filter((t) => !t.toOutside);
      for (const t of owing ?? []) {
        expect(t.canRecord).toBe(t.toUserId === ben.id);
      }
    });

    it("is on the dashboard's payments when the role is known", async () => {
      const { anna, ben } = await household();
      cost({
        amountMinor: 10000,
        paidByUserId: anna.id,
        participantIds: [anna.id, ben.id],
      });
      expect(
        dashboardBalances(ctx(), ben.id, "member").suggestedPayments[0],
      ).toMatchObject({ canRecord: false });
      expect(
        dashboardBalances(ctx(), anna.id, "member").suggestedPayments[0],
      ).toMatchObject({ canRecord: true });
      expect(
        dashboardBalances(ctx(), ben.id).suggestedPayments[0],
      ).not.toHaveProperty("canRecord");
    });
  });
});
