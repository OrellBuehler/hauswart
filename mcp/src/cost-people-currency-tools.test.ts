import { describe, expect, it } from "vitest";
import { useMcp, type Json } from "./test-harness";

const ALL = ["read", "write", "costs:write"] as const;

describe("several payers, exact shares and conversions", () => {
  const mcp = useMcp();
  const base = { title: "Einkauf", category: "groceries", book: "Haushalt" };

  describe("payers", () => {
    it("books an entry several people paid for, each with their amount", async () => {
      const { ok, call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "60.00", Ben: "40" },
      });
      expect(reply.summary).toMatch(
        /^Booked 100\.00 CHF "Einkauf" \(groceries\) in Haushalt, paid by (Anna 60\.00 CHF \+ Ben 40\.00 CHF|Ben 40\.00 CHF \+ Anna 60\.00 CHF)\.$/,
      );
      expect(reply.json.paidBy).toBeUndefined();
      expect([...(reply.json as Json).payers].sort()).toEqual([
        "Anna: 60.00 CHF",
        "Ben: 40.00 CHF",
      ]);
      const [row] = (await ok("list_costs", {})).costs;
      expect([...row.payers].sort()).toEqual([
        "Anna: 60.00 CHF",
        "Ben: 40.00 CHF",
      ]);
      expect(row.paidBy).toBeUndefined();
    });

    it("counts each payer in the balances", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      await ok("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "70", Ben: "30" },
      });
      const { people } = await ok("get_balances");
      expect(people).toEqual([
        {
          person: "Anna",
          paid: "70.00 CHF",
          share: "50.00 CHF",
          balance: "20.00 CHF",
        },
        {
          person: "Ben",
          paid: "30.00 CHF",
          share: "50.00 CHF",
          balance: "-20.00 CHF",
        },
      ]);
    });

    it("says how far off the amounts are", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const short = await call("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "60.00", Ben: "30" },
      });
      expect(short.isError).toBe(true);
      expect(short.text).toContain(
        "The payers add up to 90.00 CHF, the amount is 100.00 CHF: 10.00 CHF missing.",
      );
      const over = await call("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "80", Ben: "30" },
      });
      expect(over.text).toContain("10.00 CHF too much.");
    });

    it("refuses paidBy together with payers, nobody and an empty amount", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const both = await call("create_cost", {
        ...base,
        amount: "100",
        paidBy: "Ben",
        payers: { Anna: "100" },
      });
      expect(both.text).toContain("Give paidBy or payers, not both.");
      const nobody = await call("create_cost", {
        ...base,
        amount: "100",
        payers: {},
      });
      expect(nobody.text).toContain("payers names nobody");
      const zero = await call("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "100", Ben: "0" },
      });
      expect(zero.text).toContain("positive");
    });

    it("takes the amounts of a refund positive and reads them back as the refund's", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const refund = await ok("create_cost", {
        ...base,
        amount: "-50",
        payers: { Anna: "30", Ben: "20" },
      });
      expect(refund.amount).toBe("-50.00 CHF");
      expect([...refund.payers].sort()).toEqual([
        "Anna: -30.00 CHF",
        "Ben: -20.00 CHF",
      ]);
    });

    it("changes the payers, and back to one payer", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", { ...base, amount: "100" });
      expect(cost.paidBy).toBe("Anna");
      const two = await ok("update_cost", {
        id: cost.id,
        payers: { Anna: "30", Ben: "70" },
      });
      expect([...two.payers].sort()).toEqual([
        "Anna: 30.00 CHF",
        "Ben: 70.00 CHF",
      ]);
      const one = await ok("update_cost", { id: cost.id, paidBy: "Ben" });
      expect(one.paidBy).toBe("Ben");
      expect(one.payers).toBeUndefined();
    });

    it("scales the payers when only the amount changes, or takes new ones with it", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "60", Ben: "40" },
      });
      const moved = await ok("update_cost", { id: cost.id, amount: "120" });
      expect([...moved.payers].sort()).toEqual([
        "Anna: 72.00 CHF",
        "Ben: 48.00 CHF",
      ]);
      const both = await ok("update_cost", {
        id: cost.id,
        amount: "120",
        payers: { Anna: "60", Ben: "60" },
      });
      expect(both.amount).toBe("120.00 CHF");
      expect([...both.payers].sort()).toEqual([
        "Anna: 60.00 CHF",
        "Ben: 60.00 CHF",
      ]);
    });
  });

  describe("shares", () => {
    it("splits by exact amounts", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "100",
        shares: { Anna: "42.50", Ben: "57.50" },
      });
      expect(cost.split).toBe("custom");
      expect([...cost.shares].sort()).toEqual([
        "Anna: 42.50 CHF",
        "Ben: 57.50 CHF",
      ]);
    });

    it("says how far off the amounts are", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("create_cost", {
        ...base,
        amount: "100",
        shares: { Anna: "42.50", Ben: "50" },
      });
      expect(reply.text).toContain(
        "The shares add up to 92.50 CHF, the amount is 100.00 CHF: 7.50 CHF missing.",
      );
    });

    it("splits by parts, the remainder to the larger part", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "100",
        shares: { Anna: 2, Ben: "1" },
        byParts: true,
      });
      expect(cost.split).toBe("custom");
      expect([...cost.shares].sort()).toEqual([
        "Anna: 66.67 CHF",
        "Ben: 33.33 CHF",
      ]);
    });

    it("takes parts with decimals and leaves out somebody with no part", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "90",
        shares: { Anna: "1.5", Ben: "1,5" },
        byParts: true,
      });
      expect([...cost.shares].sort()).toEqual([
        "Anna: 45.00 CHF",
        "Ben: 45.00 CHF",
      ]);
    });

    it("refuses a part that is not a positive number", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      for (const part of ["0", "x", "-1"]) {
        const reply = await call("create_cost", {
          ...base,
          amount: "100",
          shares: { Anna: part, Ben: "1" },
          byParts: true,
        });
        expect(reply.isError).toBe(true);
        expect(reply.text).toContain("parts when byParts is set");
      }
    });

    it("refuses shares next to split or participants", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const split = await call("create_cost", {
        ...base,
        amount: "100",
        shares: { Anna: "50", Ben: "50" },
        split: "equal",
      });
      expect(split.text).toContain("leave out split and participants");
      const people = await call("create_cost", {
        ...base,
        amount: "100",
        shares: { Anna: "50", Ben: "50" },
        participants: ["Anna"],
      });
      expect(people.text).toContain("leave out split and participants");
    });

    it("refuses byParts without shares instead of ignoring it", async () => {
      const { call, ok } = await mcp.connect({ scopes: [...ALL] });
      const alone = await call("create_cost", {
        ...base,
        amount: "100",
        byParts: true,
      });
      expect(alone.isError).toBe(true);
      expect(alone.text).toContain("[invalid_request]");
      expect(alone.text).toContain("byParts");
      const withPayers = await call("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "60", Ben: "40" },
        byParts: true,
      });
      expect(withPayers.isError).toBe(true);
      expect(withPayers.text).toContain("byParts");
      expect(withPayers.text).toContain("payers are amounts");
      const cost = await ok("create_cost", { ...base, amount: "100" });
      const change = await call("update_cost", { id: cost.id, byParts: true });
      expect(change.isError).toBe(true);
      expect(change.text).toContain("[invalid_request]");
      expect(change.text).toContain("byParts");
      const changePayers = await call("update_cost", {
        id: cost.id,
        payers: { Anna: "60", Ben: "40" },
        byParts: true,
      });
      expect(changePayers.isError).toBe(true);
      expect(changePayers.text).toContain("byParts");
      const untouched = (await ok("list_costs", {})).costs[0];
      expect(untouched.payers).toBeUndefined();
    });

    it("keeps byParts for shares next to payers", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "100",
        payers: { Anna: "60", Ben: "40" },
        shares: { Anna: "1", Ben: "3" },
        byParts: true,
      });
      expect([...cost.shares].sort()).toEqual([
        "Anna: 25.00 CHF",
        "Ben: 75.00 CHF",
      ]);
    });

    it("refuses an empty list of participants when changing an entry", async () => {
      const { call, ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "100",
        participants: ["Anna"],
      });
      const reply = await call("update_cost", {
        id: cost.id,
        participants: [],
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain("participants");
      const again = (await ok("list_costs", {})).costs[0];
      expect(again.shares).toEqual(["Anna: 100.00 CHF"]);
    });

    it("changes the split of an entry to exact amounts and by parts", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", { ...base, amount: "100" });
      const exact = await ok("update_cost", {
        id: cost.id,
        shares: { Anna: "30", Ben: "70" },
      });
      expect(exact.split).toBe("custom");
      expect([...exact.shares].sort()).toEqual([
        "Anna: 30.00 CHF",
        "Ben: 70.00 CHF",
      ]);
      const parts = await ok("update_cost", {
        id: cost.id,
        shares: { Anna: "1", Ben: "3" },
        byParts: true,
      });
      expect([...parts.shares].sort()).toEqual([
        "Anna: 25.00 CHF",
        "Ben: 75.00 CHF",
      ]);
    });

    it("rejects an unknown name and lists the members", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("create_cost", {
        ...base,
        amount: "100",
        shares: { Anna: "50", Eva: "50" },
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain("Members: Anna, Ben");
    });
  });

  describe("conversions", () => {
    it("books an amount in another currency with an exchange rate", async () => {
      const { ok, call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("create_cost", {
        ...base,
        amount: "100",
        currency: "EUR",
        exchangeRate: "0.9432",
      });
      expect(reply.summary).toBe(
        'Booked 100.00 EUR (= 94.32 CHF at 0.9432) "Einkauf" (groceries) in Haushalt, paid by Anna.',
      );
      expect(reply.json).toMatchObject({
        amount: "100.00 EUR",
        exchangeRate: "0.9432",
        converted: "94.32 CHF",
      });
      expect(reply.json.noRate).toBeUndefined();
      const { people } = await ok("get_balances");
      expect(people[0]).toMatchObject({
        paid: "94.32 CHF",
        share: "47.16 CHF",
      });
    });

    it("reads a comma as the point of a rate", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "10",
        currency: "EUR",
        exchangeRate: "0,95",
      });
      expect(cost.converted).toBe("9.50 CHF");
    });

    it("books an amount with what it came to in the household currency", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "50",
        currency: "EUR",
        convertedAmount: "47.10",
      });
      expect(cost).toMatchObject({
        amount: "50.00 EUR",
        converted: "47.10 CHF",
        exchangeRate: "0.942",
      });
    });

    it("says an entry without a rate counts in nothing", async () => {
      const { ok, call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("create_cost", {
        ...base,
        amount: "10",
        currency: "EUR",
      });
      expect(reply.json.noRate).toBe(true);
      expect(reply.summary).toContain("counts in no balance or total");
      expect(reply.summary).toContain("exchangeRate or convertedAmount");
      const list = await call("list_costs", {});
      expect(list.summary).toContain(
        "1 in another currency without an exchange rate",
      );
      expect((list.json as Json).costs[0].noRate).toBe(true);
      expect((await ok("get_balances")).otherCurrencyEntries).toBe(1);
    });

    it("counts nothing for the converted entry's missing rate once it is set or cleared", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "10",
        currency: "EUR",
      });
      const set = await ok("update_cost", {
        id: cost.id,
        exchangeRate: "0.95",
      });
      expect(set).toMatchObject({
        converted: "9.50 CHF",
        exchangeRate: "0.95",
      });
      expect(set.noRate).toBeUndefined();
      expect((await ok("get_balances")).otherCurrencyEntries).toBeUndefined();
      const cleared = await ok("update_cost", {
        id: cost.id,
        exchangeRate: null,
      });
      expect(cleared.noRate).toBe(true);
      expect(cleared.converted).toBeUndefined();
    });

    it("converts by an amount when updating", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      const cost = await ok("create_cost", {
        ...base,
        amount: "20",
        currency: "EUR",
      });
      const set = await ok("update_cost", {
        id: cost.id,
        convertedAmount: "18.50",
      });
      expect(set.converted).toBe("18.50 CHF");
    });

    it("refuses both a rate and an amount, and a conversion in the household currency", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const both = await call("create_cost", {
        ...base,
        amount: "10",
        currency: "EUR",
        exchangeRate: "0.9",
        convertedAmount: "9",
      });
      expect(both.text).toContain(
        "Give exchangeRate or convertedAmount, not both.",
      );
      const home = await call("create_cost", {
        ...base,
        amount: "10",
        exchangeRate: "1.1",
      });
      expect(home.text).toContain(
        "are for an amount in another currency than CHF",
      );
      const negative = await call("create_cost", {
        ...base,
        amount: "10",
        currency: "EUR",
        convertedAmount: "-9",
      });
      expect(negative.isError).toBe(true);
    });

    it("shows the last used rates in whoami", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      expect((await ok("whoami")).household.exchangeRates).toBeUndefined();
      await ok("create_cost", {
        ...base,
        amount: "50",
        currency: "EUR",
        convertedAmount: "47.10",
      });
      const { household } = await ok("whoami");
      expect(household.exchangeRates).toEqual([
        expect.stringMatching(/^1 EUR = 0\.942 CHF \(\d{4}-\d{2}-\d{2}\)$/),
      ]);
    });
  });

  describe("payments in another currency", () => {
    it("records a payment with a rate and says what it came to", async () => {
      const { ok, call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("record_settlement", {
        from: "Ben",
        to: "Anna",
        amount: "20",
        currency: "EUR",
        exchangeRate: "0.95",
      });
      expect(reply.summary).toContain(
        "Recorded: Ben paid Anna 20.00 EUR (= 19.00 CHF at 0.95).",
      );
      expect(reply.json).toMatchObject({
        amount: "20.00 EUR",
        exchangeRate: "0.95",
        converted: "19.00 CHF",
      });
      const listed = (await ok("list_settlements", {})).payments;
      expect(listed[0]).toMatchObject({ converted: "19.00 CHF" });
    });

    it("warns that a payment without a rate moves no balance, and updates it later", async () => {
      const { ok, call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("record_settlement", {
        from: "Ben",
        to: "Anna",
        amount: "20",
        currency: "EUR",
      });
      expect(reply.json.noRate).toBe(true);
      expect(reply.summary).toContain("moves no balance until one is set");
      const fixed = await call("update_settlement", {
        id: reply.json.id,
        exchangeRate: "0,9",
      });
      expect(fixed.json).toMatchObject({
        exchangeRate: "0.9",
        converted: "18.00 CHF",
      });
      expect(fixed.json.noRate).toBeUndefined();
      const cleared = await ok("update_settlement", {
        id: reply.json.id,
        exchangeRate: null,
      });
      expect(cleared.noRate).toBe(true);
    });

    it("refuses a conversion for a payment in the household currency", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const reply = await call("record_settlement", {
        from: "Ben",
        to: "Anna",
        amount: "20",
        exchangeRate: "0.9",
      });
      expect(reply.isError).toBe(true);
    });
  });
});
