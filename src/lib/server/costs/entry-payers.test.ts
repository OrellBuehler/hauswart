import { describe, expect, it } from "vitest";
import {
  createCostRequestSchema,
  updateCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { costBalances } from "./balances";
import { listCostBooks } from "./books";
import {
  createCost,
  getCost,
  listCosts,
  recordCost,
  updateCost,
} from "./costs";
import { costsCsv } from "./csv";
import { costsSummary } from "./summary";

type Fields = Record<string, unknown>;

describe("several payers on a cost entry", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const haushalt = () =>
    listCostBooks(ctx(), {}, { limit: 50 }).items.find(
      (b) => b.name === "Haushalt",
    )!.id;
  const book = (over: Fields = {}) => ({ bookId: haushalt(), ...over });
  const entry = (over: Fields = {}) =>
    createCost(
      ctx(),
      createCostRequestSchema.parse({
        title: "Einkauf",
        amountMinor: 10000,
        category: "groceries",
        date: "2026-03-10",
        ...book(),
        ...over,
      }),
      null,
    );
  const patch = (id: string, over: Fields) =>
    updateCost(ctx(), id, updateCostRequestSchema.parse(over));
  const payersOf = (c: ReturnType<typeof getCost>) =>
    Object.fromEntries(c.payers.map((p) => [p.userName, p.amountMinor]));
  const fieldsOf = (fn: () => unknown): string[] => {
    try {
      fn();
    } catch (err) {
      const e = err as {
        status?: number;
        details?: { body?: { fieldErrors?: object } };
      };
      expect(e.status).toBe(400);
      return Object.keys(e.details?.body?.fieldErrors ?? {});
    }
    throw new Error("expected a refusal");
  };
  const balances = () =>
    Object.fromEntries(
      costBalances(ctx(), {}).people.map((p) => [p.userName, p.balanceMinor]),
    );

  async function pair() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    return { anna, ben };
  }

  it("keeps one payer as it always was: the column, no payer rows", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id });
    expect(c.paidByUserId).toBe(anna.id);
    expect(c.payers).toMatchObject([{ userId: anna.id, amountMinor: 10000 }]);
    const rows = test.db.$client
      .query("select count(*) as n from cost_entry_payers")
      .get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it("credits both when an entry was paid 60/40 (and the other way round of a refund)", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    expect(payersOf(c)).toEqual({ Anna: 6000, Ben: 4000 });
    expect(c.paidByUserId).toBe(anna.id);
    expect(c.paidByName).toBe("Anna");
    expect(balances()).toEqual({ Anna: 1000, Ben: -1000 });

    const refund = entry({
      amountMinor: -10000,
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    expect(payersOf(refund)).toEqual({ Anna: -6000, Ben: -4000 });
    expect(balances()).toEqual({ Anna: 0, Ben: 0 });
  });

  it("names a member who paid all of it and bears nothing of it (the payer is the column, no row, no share)", async () => {
    const { anna, ben } = await pair();
    const notSplit = entry({ paidByUserId: anna.id, splitMode: "none" });
    expect(notSplit.payers).toMatchObject([
      { userId: anna.id, userName: "Anna", amountMinor: 10000 },
    ]);
    // Anna paid, Ben alone bears it.
    const forBen = entry({
      paidByUserId: anna.id,
      splitMode: "equal",
      participantIds: [ben.id],
    });
    expect(forBen.shares.map((s) => s.userName)).toEqual(["Ben"]);
    expect(forBen.payers).toMatchObject([
      { userId: anna.id, userName: "Anna", amountMinor: 10000 },
    ]);
    // The same in a list, which reads the names of all its entries together.
    const listed = listCosts(ctx(), {}, { limit: 50 }, anna.id).items;
    for (const c of [notSplit, forBen]) {
      expect(listed.find((l) => l.id === c.id)!.payers).toMatchObject([
        { userName: "Anna" },
      ]);
    }
  });

  it("names the member who paid most in the column, the earlier id on a tie", async () => {
    const { anna, ben } = await pair();
    const [first, second] = [anna, ben].sort((a, b) => (a.id < b.id ? -1 : 1));
    const c = entry({
      payers: [
        { userId: second!.id, amountMinor: 5000 },
        { userId: first!.id, amountMinor: 5000 },
      ],
    });
    expect(c.paidByUserId).toBe(first!.id);
    expect(c.payers.map((p) => p.userId)).toEqual([first!.id, second!.id]);
  });

  it("refuses payers that do not add up, repeat or are no member (400 on payers)", async () => {
    const { anna, ben } = await pair();
    const refuse = (payers: unknown) =>
      expect(fieldsOf(() => entry({ payers }))).toEqual(["payers"]);
    refuse([
      { userId: anna.id, amountMinor: 6000 },
      { userId: ben.id, amountMinor: 3000 },
    ]);
    refuse([
      { userId: anna.id, amountMinor: 5000 },
      { userId: anna.id, amountMinor: 5000 },
    ]);
    refuse([{ userId: "nobody", amountMinor: 10000 }]);
    expect(
      createCostRequestSchema.safeParse({
        title: "x",
        amountMinor: 10000,
        category: "groceries",
        payers: [
          { userId: anna.id, amountMinor: 10000 },
          { userId: ben.id, amountMinor: 0 },
        ],
      }).success,
    ).toBe(false);
  });

  it("refuses payers together with paidByUserId", async () => {
    const { anna } = await pair();
    expect(() =>
      entry({
        paidByUserId: anna.id,
        payers: [{ userId: anna.id, amountMinor: 10000 }],
      }),
    ).toThrowError(expect.objectContaining({ status: 400 }));
  });

  it("scales the payers when the amount changes, adding up exactly", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    const changed = patch(c.id, { amountMinor: 10001 });
    expect(payersOf(changed)).toEqual({ Anna: 6001, Ben: 4000 });
    expect(changed.payers.reduce((sum, p) => sum + p.amountMinor, 0)).toBe(
      10001,
    );
    const flipped = patch(c.id, { amountMinor: -10001 });
    expect(payersOf(flipped)).toEqual({ Anna: -6001, Ben: -4000 });
  });

  it("replaces the payers, and a single row makes one person the only payer", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    const only = patch(c.id, {
      payers: [{ userId: ben.id, amountMinor: 10000 }],
    });
    expect(payersOf(only)).toEqual({ Ben: 10000 });
    expect(only.paidByUserId).toBe(ben.id);
    const rows = test.db.$client
      .query("select count(*) as n from cost_entry_payers")
      .get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it("treats the paidByUserId a client echoes back as no change", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    const echoed = patch(c.id, {
      title: "Wocheneinkauf",
      paidByUserId: c.paidByUserId,
    });
    expect(echoed.title).toBe("Wocheneinkauf");
    expect(payersOf(echoed)).toEqual({ Anna: 6000, Ben: 4000 });
  });

  it("makes somebody else the only payer with paidByUserId, and nobody with null", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    const other = patch(c.id, { paidByUserId: ben.id });
    expect(payersOf(other)).toEqual({ Ben: 10000 });
    const none = patch(c.id, { paidByUserId: null });
    expect(none.payers).toEqual([]);
    expect(none.paidByUserId).toBeNull();
    expect(costBalances(ctx(), {}).unassignedPayerCount).toBe(1);
  });

  it("deletes the payer rows with the entry's change of payers and with the entry", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    test.db.$client.run("delete from cost_entries where id = ?", [c.id]);
    const rows = test.db.$client
      .query("select count(*) as n from cost_entry_payers")
      .get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it("lists the payers and filters paidBy by anybody who paid", async () => {
    const { anna, ben } = await pair();
    entry({
      title: "Geteilt",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    entry({ title: "Allein", paidByUserId: anna.id });
    const byBen = listCosts(
      ctx(),
      { paidBy: ben.id },
      { limit: 20 },
      anna.id,
    ).items;
    expect(byBen.map((c) => c.title)).toEqual(["Geteilt"]);
    const byAnna = listCosts(
      ctx(),
      { paidBy: anna.id },
      { limit: 20 },
      anna.id,
    ).items;
    expect(byAnna.map((c) => c.title).sort()).toEqual(["Allein", "Geteilt"]);
  });

  it("answers a retry of the same payers with the first entry and refuses other payers", async () => {
    const { anna, ben } = await pair();
    const request = (over: Fields = {}) =>
      createCostRequestSchema.parse({
        title: "Einkauf",
        amountMinor: 10000,
        category: "groceries",
        date: "2026-03-10",
        bookId: haushalt(),
        splitMode: "equal",
        idempotencyKey: "payers-key-1",
        payers: [
          { userId: ben.id, amountMinor: 4000 },
          { userId: anna.id, amountMinor: 6000 },
        ],
        ...over,
      });
    const first = recordCost(ctx(), request(), anna.id);
    expect(first.replayed).toBe(false);
    const again = recordCost(ctx(), request(), anna.id);
    expect(again.replayed).toBe(true);
    expect(again.cost.id).toBe(first.cost.id);
    expect(() =>
      recordCost(
        ctx(),
        request({
          payers: [
            { userId: anna.id, amountMinor: 5000 },
            { userId: ben.id, amountMinor: 5000 },
          ],
        }),
        anna.id,
      ),
    ).toThrowError(
      expect.objectContaining({
        status: 409,
        details: expect.objectContaining({ code: "idempotency_key_reused" }),
      }),
    );
  });

  it("counts an entry with several payers in the summary's settlement", async () => {
    const { anna, ben } = await pair();
    entry({
      splitMode: "equal",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    const summary = costsSummary(ctx(), 2026, {});
    const settled = Object.fromEntries(
      summary.people.map((p) => [p.userName, p.balanceMinor]),
    );
    expect(settled).toEqual({ Anna: 1000, Ben: -1000 });
    expect(summary.settlement).toMatchObject([
      { fromName: "Ben", toName: "Anna", amountMinor: 1000 },
    ]);
    expect(summary.unassignedPayerCount).toBe(0);
  });

  it("writes the payers of an entry into the CSV, one cell, only for entries with several", async () => {
    const { anna, ben } = await pair();
    entry({
      title: "Geteilt",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    entry({ title: "Allein", paidByUserId: anna.id });
    const csv = costsCsv(ctx(), 2026);
    const lines = csv.trim().split("\r\n");
    const header = lines[0]!.replace("﻿", "").split(";");
    const at = header.indexOf("payers");
    expect(at).toBe(header.length - 1);
    const cells = (title: string) =>
      lines.find((l) => l.includes(`;${title};`))!.split(";");
    expect(cells("Geteilt")[at]).toContain("Anna 60.00");
    expect(cells("Geteilt")[at]).toContain("Ben 40.00");
    expect(cells("Allein")[at]).toBe("");
  });
});
