import { describe, expect, it } from "vitest";
import {
  createCostRequestSchema,
  updateCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import { createSettlementRequestSchema } from "#lib/api/schemas/settlements.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { costBalances } from "./balances";
import { listCostBooks } from "./books";
import { createCost, updateCost } from "./costs";
import { costsCsv } from "./csv";
import { latestExchangeRates } from "./exchange-rates";
import { createSettlement, updateSettlement } from "./settlements";
import { costsSummary, costsYearToDate } from "./summary";

type Fields = Record<string, unknown>;

describe("entries and payments in another currency", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const haushalt = () =>
    listCostBooks(ctx(), {}, { limit: 50 }).items.find(
      (b) => b.name === "Haushalt",
    )!.id;
  const entry = (over: Fields = {}) =>
    createCost(
      ctx(),
      createCostRequestSchema.parse({
        title: "Hotel",
        amountMinor: 10000,
        currency: "EUR",
        category: "travel",
        date: "2026-03-10",
        bookId: haushalt(),
        splitMode: "equal",
        ...over,
      }),
      null,
    );
  const patch = (id: string, over: Fields) =>
    updateCost(ctx(), id, updateCostRequestSchema.parse(over));
  const pay = (over: Fields) =>
    createSettlement(
      ctx(),
      createSettlementRequestSchema.parse({ date: "2026-04-01", ...over }),
      null,
    );
  const balances = () => costBalances(ctx(), {});
  const byName = () =>
    Object.fromEntries(
      balances().people.map((p) => [p.userName, p.balanceMinor]),
    );
  const fieldOf = (fn: () => unknown): string => {
    try {
      fn();
    } catch (err) {
      const e = err as {
        status?: number;
        details?: { body?: { fieldErrors?: object } };
      };
      expect(e.status).toBe(400);
      return Object.keys(e.details?.body?.fieldErrors ?? {})[0] ?? "none";
    }
    throw new Error("expected a refusal");
  };

  async function pair() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    return { anna, ben };
  }

  it("leaves an entry in another currency out of the balances when nobody converted it", async () => {
    const { anna } = await pair();
    entry({ paidByUserId: anna.id });
    expect(balances().otherCurrencyCount).toBe(1);
    expect(byName()).toEqual({ Anna: 0, Ben: 0 });
  });

  it("moves the balances by the converted amount of a EUR entry in a CHF household", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    expect(c).toMatchObject({
      amountMinor: 10000,
      currency: "EUR",
      exchangeRate: "0.9432",
      baseAmountMinor: 9432,
      baseCurrency: "CHF",
    });
    expect(c.shares.map((s) => s.convertedMinor)).toEqual([4716, 4716]);
    expect(c.payers.map((p) => p.convertedMinor)).toEqual([9432]);
    expect(balances().otherCurrencyCount).toBe(0);
    expect(byName()).toEqual({ Anna: 4716, Ben: -4716 });
  });

  it("freezes the rate that a converted amount implies", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, convertedAmountMinor: 9433 });
    expect(c).toMatchObject({
      exchangeRate: "0.9433",
      baseAmountMinor: 9433,
      baseCurrency: "CHF",
    });
    expect(c.shares.map((s) => s.convertedMinor)).toEqual([4717, 4716]);
    expect(c.shares.reduce((sum, s) => sum + (s.convertedMinor ?? 0), 0)).toBe(
      9433,
    );
  });

  it("converts a refund with the sign of the entry", async () => {
    const { anna } = await pair();
    const c = entry({
      amountMinor: -10000,
      paidByUserId: anna.id,
      exchangeRate: "0.9432",
    });
    expect(c.baseAmountMinor).toBe(-9432);
    expect(byName()).toEqual({ Anna: -4716, Ben: 4716 });
  });

  it("rounds half up in exact arithmetic", async () => {
    await pair();
    expect(entry({ amountMinor: 5, exchangeRate: "0.5" }).baseAmountMinor).toBe(
      3,
    );
    expect(
      entry({ amountMinor: 333, exchangeRate: "0.123456789012" })
        .baseAmountMinor,
    ).toBe(41);
  });

  it("refuses a conversion that is not allowed, on the field that named it", async () => {
    await pair();
    expect(
      fieldOf(() => entry({ exchangeRate: "0.9", convertedAmountMinor: 9000 })),
    ).toBe("convertedAmountMinor");
    expect(fieldOf(() => entry({ currency: "CHF", exchangeRate: "1.1" }))).toBe(
      "exchangeRate",
    );
    expect(
      fieldOf(() => entry({ currency: "CHF", convertedAmountMinor: 9000 })),
    ).toBe("convertedAmountMinor");
    expect(fieldOf(() => entry({ amountMinor: 1, exchangeRate: "0.1" }))).toBe(
      "exchangeRate",
    );
    for (const rate of [
      "0",
      "-1",
      "1,5",
      "abc",
      "1234567",
      "0.1234567890123",
    ]) {
      expect(
        createCostRequestSchema.safeParse({
          title: "x",
          amountMinor: 100,
          category: "travel",
          currency: "EUR",
          exchangeRate: rate,
        }).success,
      ).toBe(false);
    }
  });

  it("recomputes the conversion at the stored rate when the amount changes", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    const bigger = patch(c.id, { amountMinor: 20000 });
    expect(bigger).toMatchObject({
      exchangeRate: "0.9432",
      baseAmountMinor: 18864,
    });
    expect(byName()).toEqual({ Anna: 9432, Ben: -9432 });
    const refund = patch(c.id, { amountMinor: -20000 });
    expect(refund.baseAmountMinor).toBe(-18864);
  });

  it("keeps the conversion when nothing about the amount changes", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    const renamed = patch(c.id, { title: "Hotel Nizza" });
    expect(renamed).toMatchObject({
      exchangeRate: "0.9432",
      baseAmountMinor: 9432,
    });
  });

  it("takes a new rate, a new converted amount, or none (null)", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    expect(patch(c.id, { exchangeRate: "1" }).baseAmountMinor).toBe(10000);
    const implied = patch(c.id, { convertedAmountMinor: 9000 });
    expect(implied).toMatchObject({
      exchangeRate: "0.9",
      baseAmountMinor: 9000,
    });
    const cleared = patch(c.id, { exchangeRate: null });
    expect(cleared).toMatchObject({
      exchangeRate: null,
      baseAmountMinor: null,
      baseCurrency: null,
    });
    expect(balances().otherCurrencyCount).toBe(1);
    const again = patch(c.id, { convertedAmountMinor: null });
    expect(again.exchangeRate).toBeNull();
  });

  it("refuses naming both fields on a PATCH, and a rate on the household currency", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    expect(
      fieldOf(() =>
        patch(c.id, { exchangeRate: "1", convertedAmountMinor: 100 }),
      ),
    ).toBe("convertedAmountMinor");
    expect(
      fieldOf(() => patch(c.id, { currency: "CHF", exchangeRate: "1" })),
    ).toBe("exchangeRate");
  });

  it("drops the conversion when the currency changes, and takes a new one in the same request", async () => {
    const { anna } = await pair();
    const c = entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    const usd = patch(c.id, { currency: "USD" });
    expect(usd).toMatchObject({ exchangeRate: null, baseAmountMinor: null });
    const converted = patch(c.id, { currency: "GBP", exchangeRate: "1.1" });
    expect(converted).toMatchObject({
      currency: "GBP",
      exchangeRate: "1.1",
      baseAmountMinor: 11000,
    });
    const home = patch(c.id, { currency: "CHF" });
    expect(home).toMatchObject({ exchangeRate: null, baseAmountMinor: null });
    expect(balances().otherCurrencyCount).toBe(0);
  });

  it("scales payers by the conversion too, so what was paid adds up to what it came to", async () => {
    const { anna, ben } = await pair();
    const c = entry({
      exchangeRate: "0.9433",
      payers: [
        { userId: anna.id, amountMinor: 6000 },
        { userId: ben.id, amountMinor: 4000 },
      ],
    });
    expect(c.baseAmountMinor).toBe(9433);
    const converted = Object.fromEntries(
      c.payers.map((p) => [p.userName, p.convertedMinor]),
    );
    expect(converted).toEqual({ Anna: 5660, Ben: 3773 });
    // The odd cent of the equal split goes to the earlier id, whoever that is.
    const balance = byName();
    expect([943, 944]).toContain(balance.Anna);
    expect(balance.Ben).toBe(-(balance.Anna as number));
  });

  it("counts the converted amount in the summary, the dashboard and the CSV", async () => {
    const { anna } = await pair();
    entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    entry({ title: "Ohne Kurs", amountMinor: 700, paidByUserId: anna.id });
    entry({
      title: "Daheim",
      currency: "CHF",
      amountMinor: 1250,
      paidByUserId: anna.id,
    });
    const summary = costsSummary(ctx(), 2026, {});
    expect(summary.expenseTotalMinor).toBe(9432 + 1250);
    expect(summary.otherCurrencyCount).toBe(1);
    const year = costsYearToDate(ctx());
    expect(year.totalMinor).toBe(9432 + 1250);
    const csv = costsCsv(ctx(), 2026).trim().split("\r\n");
    const header = csv[0]!.replace("﻿", "").split(";");
    const rate = header.indexOf("exchange_rate");
    const household = header.indexOf("amount_household");
    expect(rate).toBeGreaterThan(-1);
    expect(household).toBe(rate + 1);
    const hotel = csv.find((l) => l.includes(";Hotel;"))!.split(";");
    expect(hotel[rate]).toBe("0.9432");
    expect(hotel[household]).toBe("94.32");
    const home = csv.find((l) => l.includes(";Daheim;"))!.split(";");
    expect(home[rate]).toBe("");
    expect(home[household]).toBe("12.50");
    const plain = csv.find((l) => l.includes(";Ohne Kurs;"))!.split(";");
    expect(plain[rate]).toBe("");
    expect(plain[household]).toBe("");
  });

  it("ignores a conversion into a currency the household no longer uses", async () => {
    const { anna } = await pair();
    entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
    test.db.$client.run("update household set currency = 'EUR'");
    expect(balances().otherCurrencyCount).toBe(0);
    test.db.$client.run("update household set currency = 'USD'");
    expect(balances().otherCurrencyCount).toBe(1);
  });

  describe("payments", () => {
    it("moves the balances by the converted amount of a payment in another currency", async () => {
      const { anna, ben } = await pair();
      entry({ paidByUserId: anna.id, exchangeRate: "0.9432" });
      const p = pay({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 3000,
        currency: "EUR",
        exchangeRate: "0.94",
      });
      expect(p).toMatchObject({
        exchangeRate: "0.94",
        baseAmountMinor: 2820,
        baseCurrency: "CHF",
      });
      expect(byName()).toEqual({ Anna: 4716 - 2820, Ben: -4716 + 2820 });
      expect(balances().otherCurrencyCount).toBe(0);
    });

    it("leaves a payment in another currency without a conversion out, and counts it", async () => {
      const { anna, ben } = await pair();
      pay({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 3000,
        currency: "EUR",
      });
      expect(balances().otherCurrencyCount).toBe(1);
      expect(byName()).toEqual({ Anna: 0, Ben: 0 });
    });

    it("takes a converted amount, and refuses a conversion on the household currency", async () => {
      const { anna, ben } = await pair();
      const p = pay({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 3000,
        currency: "EUR",
        convertedAmountMinor: 2900,
      });
      expect(p.exchangeRate).toBe("0.966666666667");
      expect(
        fieldOf(() =>
          pay({
            fromUserId: ben.id,
            toUserId: anna.id,
            amountMinor: 3000,
            exchangeRate: "1.1",
          }),
        ),
      ).toBe("exchangeRate");
    });

    it("recomputes, drops or clears the conversion when the payment changes", async () => {
      const { anna, ben } = await pair();
      const p = pay({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 3000,
        currency: "EUR",
        exchangeRate: "0.94",
      });
      const receiver = { id: anna.id, role: "member" as const };
      const bigger = updateSettlement(
        ctx(),
        p.id,
        { amountMinor: 4000 },
        receiver,
      );
      expect(bigger.baseAmountMinor).toBe(3760);
      const dropped = updateSettlement(
        ctx(),
        p.id,
        { currency: "USD" },
        receiver,
      );
      expect(dropped.exchangeRate).toBeNull();
      const again = updateSettlement(
        ctx(),
        p.id,
        { currency: "EUR", convertedAmountMinor: 3700 },
        receiver,
      );
      expect(again).toMatchObject({ baseAmountMinor: 3700 });
      const cleared = updateSettlement(
        ctx(),
        p.id,
        { exchangeRate: null },
        receiver,
      );
      expect(cleared.baseAmountMinor).toBeNull();
    });
  });

  describe("the rates the household used", () => {
    it("answers the latest rate per foreign currency, by date, then entry order", async () => {
      const { anna } = await pair();
      expect(latestExchangeRates(ctx())).toEqual({
        baseCurrency: "CHF",
        items: [],
      });
      entry({
        paidByUserId: anna.id,
        exchangeRate: "0.94",
        date: "2026-03-01",
      });
      entry({
        paidByUserId: anna.id,
        exchangeRate: "0.95",
        date: "2026-03-20",
      });
      entry({
        paidByUserId: anna.id,
        exchangeRate: "0.93",
        date: "2026-02-01",
      });
      entry({
        paidByUserId: anna.id,
        currency: "USD",
        exchangeRate: "0.88",
        date: "2026-01-05",
      });
      entry({ paidByUserId: anna.id, date: "2026-04-01" });
      expect(latestExchangeRates(ctx())).toEqual({
        baseCurrency: "CHF",
        items: [
          { currency: "EUR", rate: "0.95", date: "2026-03-20" },
          { currency: "USD", rate: "0.88", date: "2026-01-05" },
        ],
      });
    });

    it("lets a payment's rate be the latest, and clears with the conversion", async () => {
      const { anna, ben } = await pair();
      const c = entry({
        paidByUserId: anna.id,
        exchangeRate: "0.94",
        date: "2026-03-01",
      });
      pay({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 1000,
        currency: "EUR",
        exchangeRate: "0.97",
        date: "2026-04-01",
      });
      expect(latestExchangeRates(ctx()).items).toEqual([
        { currency: "EUR", rate: "0.97", date: "2026-04-01" },
      ]);
      patch(c.id, { exchangeRate: null });
      expect(latestExchangeRates(ctx()).items).toHaveLength(1);
    });
  });
});
