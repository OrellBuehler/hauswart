import { describe, expect, it } from "vitest";
import { costBalancesSchema } from "#lib/api/schemas/costs.ts";
import { costBookSchema } from "#lib/api/schemas/cost-books.ts";
import { settlementSchema } from "#lib/api/schemas/settlements.ts";
import { createCaller, errorCode, errorDetailCode } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

describe("settlements API: only the receiver records a payment", () => {
  useTestDB();

  async function setup() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const carl = await createTestUser({ displayName: "Carl" });
    const boss = await createTestUser({ displayName: "Dora", role: "admin" });
    const as = (user: Awaited<ReturnType<typeof createTestUser>>) =>
      createCaller({ session: loginTestUser(user).token });
    const pay = (
      caller: ReturnType<typeof as>,
      json: Record<string, unknown> = {},
    ) =>
      caller("POST", "/api/v1/settlements", {
        json: {
          fromUserId: ben.id,
          toUserId: anna.id,
          amountMinor: 5000,
          ...json,
        },
      });
    return { anna, ben, carl, boss, as, pay };
  }

  it("lets the receiver record, change and delete a payment", async () => {
    const { anna, as, pay } = await setup();
    const call = as(anna);
    const created = await pay(call);
    expect(created.res.status).toBe(201);
    const s = settlementSchema.parse(created.body);
    expect(s.canEdit).toBe(true);
    const patched = await call("PATCH", `/api/v1/settlements/${s.id}`, {
      json: { amountMinor: 4000 },
    });
    expect(patched.res.status).toBe(200);
    expect(settlementSchema.parse(patched.body).amountMinor).toBe(4000);
    expect(
      (await call("DELETE", `/api/v1/settlements/${s.id}`)).res.status,
    ).toBe(204);
  });

  it("refuses the one who pays with a 403 that says why", async () => {
    const { ben, as, pay } = await setup();
    const r = await pay(as(ben));
    expect(r.res.status).toBe(403);
    expect(errorCode(r)).toBe("forbidden");
    expect(errorDetailCode(r)).toBe("settlement_receiver_only");
  });

  it("refuses a member who is neither side, also with a bearer token", async () => {
    const { carl, pay } = await setup();
    const token = await createTestToken(carl, {
      scopes: ["read", "costs:write"],
    });
    const r = await pay(createCaller({ bearer: token.token }));
    expect(r.res.status).toBe(403);
    expect(errorDetailCode(r)).toBe("settlement_receiver_only");
  });

  it("lets an administrator record a payment between two others", async () => {
    const { boss, as, pay } = await setup();
    const r = await pay(as(boss));
    expect(r.res.status).toBe(201);
    expect(settlementSchema.parse(r.body).createdBy).toBe(boss.id);
  });

  it("still names a mistake of the receiver with a 400, and the wrong receiver with a 403", async () => {
    const { anna, ben, as, pay } = await setup();
    const same = { fromUserId: anna.id, toUserId: anna.id };
    expect((await pay(as(anna), same)).res.status).toBe(400);
    expect((await pay(as(anna), { amountMinor: 0 })).res.status).toBe(400);
    expect((await pay(as(ben), same)).res.status).toBe(403);
  });

  it("does not let the one who paid or a bystander change or delete it", async () => {
    const { anna, ben, carl, as, pay } = await setup();
    const s = settlementSchema.parse((await pay(as(anna))).body);
    for (const user of [ben, carl]) {
      const call = as(user);
      const read = await call("GET", `/api/v1/settlements/${s.id}`);
      expect(settlementSchema.parse(read.body).canEdit).toBe(false);
      const patch = await call("PATCH", `/api/v1/settlements/${s.id}`, {
        json: { amountMinor: 1 },
      });
      expect(patch.res.status).toBe(403);
      expect(errorDetailCode(patch)).toBe("settlement_receiver_only");
      const del = await call("DELETE", `/api/v1/settlements/${s.id}`);
      expect(del.res.status).toBe(403);
      expect(errorDetailCode(del)).toBe("settlement_receiver_only");
    }
    const kept = await as(anna)("GET", `/api/v1/settlements/${s.id}`);
    expect(settlementSchema.parse(kept.body).amountMinor).toBe(5000);
  });

  it("says canEdit in the list, per caller", async () => {
    const { anna, ben, boss, as, pay } = await setup();
    await pay(as(anna));
    const canEdit = async (user: Parameters<typeof as>[0]) =>
      (
        (await as(user)("GET", "/api/v1/settlements")).body as {
          items: { canEdit: boolean }[];
        }
      ).items.map((s) => s.canEdit);
    expect(await canEdit(anna)).toEqual([true]);
    expect(await canEdit(ben)).toEqual([false]);
    expect(await canEdit(boss)).toEqual([true]);
  });

  it("refuses moving the receiver to somebody the caller is not, and lets an administrator", async () => {
    const { anna, carl, boss, as, pay } = await setup();
    const s = settlementSchema.parse((await pay(as(anna))).body);
    const move = { json: { toUserId: carl.id } };
    const refused = await as(anna)(
      "PATCH",
      `/api/v1/settlements/${s.id}`,
      move,
    );
    expect(refused.res.status).toBe(403);
    expect(errorDetailCode(refused)).toBe("settlement_receiver_only");
    const moved = await as(boss)("PATCH", `/api/v1/settlements/${s.id}`, move);
    expect(moved.res.status).toBe(200);
    expect(settlementSchema.parse(moved.body).toUserId).toBe(carl.id);
  });

  it("answers a retry of the receiver's own key with 200, and refuses another person's", async () => {
    const { ben, anna, as, pay } = await setup();
    const key = { idempotencyKey: "receiver-key-0001" };
    expect((await pay(as(anna), key)).res.status).toBe(201);
    expect((await pay(as(anna), key)).res.status).toBe(200);
    expect((await pay(as(ben), key)).res.status).toBe(403);
  });

  describe("somebody from outside the household receives", () => {
    async function weekend() {
      const s = await setup();
      const made = await s.as(s.anna)("POST", "/api/v1/cost-books", {
        json: {
          name: "Skiweekend",
          participants: [
            { userId: s.anna.id },
            { userId: s.ben.id },
            { name: "Carla" },
          ],
        },
      });
      expect(made.res.status).toBe(201);
      const group = costBookSchema.parse(made.body);
      const carla = group.participants!.find((p) => p.name === "Carla")!.id;
      return { ...s, group, carla };
    }

    it("lets any member record a payment to the person from outside", async () => {
      const { ben, carl, group, carla, as, pay } = await weekend();
      const toCarla = {
        bookId: group.id,
        fromUserId: ben.id,
        toParticipantId: carla,
        toUserId: undefined,
      };
      const r = await pay(as(ben), toCarla);
      expect(r.res.status, JSON.stringify(r.body)).toBe(201);
      const s = settlementSchema.parse(r.body);
      expect(s.canEdit).toBe(true);
      const other = await as(carl)("GET", `/api/v1/settlements/${s.id}`);
      expect(settlementSchema.parse(other.body).canEdit).toBe(true);
    });

    it("refuses a payment from Carla to a member who is not the caller", async () => {
      const { anna, ben, group, carla, as, pay } = await weekend();
      const fromCarla = {
        bookId: group.id,
        fromParticipantId: carla,
        fromUserId: undefined,
        toUserId: anna.id,
      };
      const refused = await pay(as(ben), fromCarla);
      expect(refused.res.status).toBe(403);
      expect((await pay(as(anna), fromCarla)).res.status).toBe(201);
    });

    it("says canRecord on the suggested transfers of the book, per caller", async () => {
      const { anna, ben, group, as } = await weekend();
      const booked = await as(anna)("POST", "/api/v1/costs", {
        json: {
          title: "Hütte",
          amountMinor: 9000,
          category: "travel",
          date: "2026-03-10",
          bookId: group.id,
          paidByUserId: anna.id,
          splitMode: "equal",
        },
      });
      expect(booked.res.status, JSON.stringify(booked.body)).toBe(201);
      const read = async (user: Parameters<typeof as>[0]) =>
        costBalancesSchema
          .parse(
            (await as(user)("GET", `/api/v1/costs/balances?bookId=${group.id}`))
              .body,
          )
          .suggestedTransfers!.map((t) => [t.fromName, t.toName, t.canRecord])
          .sort();
      expect(await read(anna)).toEqual([
        ["Ben", "Anna", true],
        ["Carla", "Anna", true],
      ]);
      expect(await read(ben)).toEqual([
        ["Ben", "Anna", false],
        ["Carla", "Anna", false],
      ]);
    });

    it("says canRecord for everybody when the person from outside is paid", async () => {
      const { anna, ben, group, carla, as } = await weekend();
      const booked = await as(anna)("POST", "/api/v1/costs", {
        json: {
          title: "Skipass",
          amountMinor: 9000,
          category: "travel",
          date: "2026-03-10",
          bookId: group.id,
          paidByParticipantId: carla,
          splitMode: "equal",
        },
      });
      expect(booked.res.status, JSON.stringify(booked.body)).toBe(201);
      const read = async (user: Parameters<typeof as>[0]) =>
        costBalancesSchema
          .parse(
            (await as(user)("GET", `/api/v1/costs/balances?bookId=${group.id}`))
              .body,
          )
          .suggestedTransfers!.map((t) => [t.fromName, t.toName, t.canRecord])
          .sort();
      const expected = [
        ["Anna", "Carla", true],
        ["Ben", "Carla", true],
      ];
      expect(await read(anna)).toEqual(expected);
      expect(await read(ben)).toEqual(expected);
    });
  });
});

describe("balances: canRecord on the suggested payments", () => {
  useTestDB();

  it("is true for the one who receives, false for the one who pays, true for an administrator", async () => {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const boss = await createTestUser({ displayName: "Dora", role: "admin" });
    const as = (user: typeof anna) =>
      createCaller({ session: loginTestUser(user).token });
    const booked = await as(anna)("POST", "/api/v1/costs", {
      json: {
        title: "Strom",
        amountMinor: 10000,
        category: "utilities",
        date: "2026-03-10",
        paidByUserId: anna.id,
        splitMode: "equal",
        participantIds: [anna.id, ben.id],
      },
    });
    expect(booked.res.status, JSON.stringify(booked.body)).toBe(201);
    const canRecord = async (user: typeof anna) =>
      costBalancesSchema
        .parse((await as(user)("GET", "/api/v1/costs/balances")).body)
        .suggestedPayments.map((p) => [p.fromName, p.toName, p.canRecord]);
    expect(await canRecord(anna)).toEqual([["Ben", "Anna", true]]);
    expect(await canRecord(ben)).toEqual([["Ben", "Anna", false]]);
    expect(await canRecord(boss)).toEqual([["Ben", "Anna", true]]);
    const dashboard = await as(ben)("GET", "/api/v1/dashboard");
    const rows = (
      dashboard.body as {
        balances: { suggestedPayments: { canRecord?: boolean }[] };
      }
    ).balances.suggestedPayments;
    expect(rows.map((p) => p.canRecord)).toEqual([false]);
  });
});
