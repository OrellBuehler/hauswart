import { describe, expect, it } from "vitest";
import { createVehicle, useMcp, type Json } from "./test-harness";

const ALL = ["read", "write", "costs:write"] as const;

describe("tools that change costs", () => {
  const mcp = useMcp();
  const connect = () => mcp.connect({ scopes: [...ALL] });

  describe("update_cost", () => {
    it("changes only the fields passed and reads the amount in the entry's currency", async () => {
      const { ok } = await connect();
      const cost = await ok("create_cost", {
        title: "Dachrinne",
        amount: "100",
        category: "repair",
        payee: "Muster AG",
      });
      const saved = await ok("update_cost", {
        id: cost.id,
        amount: "120.50",
        payee: null,
      });
      expect(saved).toMatchObject({
        title: "Dachrinne",
        amount: "120.50 CHF",
        category: "repair",
      });
      expect(saved.payee).toBeUndefined();
    });

    it("moves an entry to another book, replaces its tags and marks it reviewed", async () => {
      const { ok } = await connect();
      await ok("save_cost_tag", { name: "Ferien" });
      const cost = await ok("create_cost", {
        title: "Einkauf",
        amount: "42",
        category: "groceries",
      });
      const moved = await ok("update_cost", {
        id: cost.id,
        book: "Haushalt",
        tags: ["ferien"],
      });
      expect(moved).toMatchObject({ book: "Haushalt", tags: ["Ferien"] });
      const reviewed = await ok("update_cost", { id: cost.id, reviewed: true });
      expect(reviewed.needsReview).toBeUndefined();
      expect(reviewed.book).toBe("Haushalt");
    });

    it("refuses a call that names no field and a category that does not exist", async () => {
      const { ok, call } = await connect();
      const cost = await ok("create_cost", {
        title: "Einkauf",
        amount: "42",
        category: "groceries",
      });
      const empty = await call("update_cost", { id: cost.id });
      expect(empty.text).toContain("Nothing to change");
      const wrong = await call("update_cost", {
        id: cost.id,
        category: "sweets",
      });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toContain("groceries");
    });

    it("is offered with costs:write only", async () => {
      const writer = await mcp.connect({ scopes: ["read", "write"] });
      const names = (await writer.client.listTools()).tools.map((t) => t.name);
      for (const name of [
        "update_cost",
        "update_settlement",
        "save_cost_book",
        "save_cost_tag",
        "save_cost_budget",
        "save_cost_recurrence",
        "update_fuel_log",
      ]) {
        expect(names, name).not.toContain(name);
      }
      expect(names).toContain("list_settlements");
    });
  });

  describe("payments", () => {
    it("lists the recorded payments and corrects one", async () => {
      const { ok, today } = await connect();
      const paid = await ok("record_settlement", { to: "Ben", amount: "45" });
      const list = await ok("list_settlements", { person: "Ben" });
      expect(list.payments).toEqual([
        expect.objectContaining({
          id: paid.id,
          from: "Anna",
          to: "Ben",
          amount: "45.00 CHF",
          date: today,
        }),
      ]);
      const fixed = await ok("update_settlement", {
        id: paid.id,
        amount: "54",
        book: "Haushalt",
        note: "Twint",
      });
      expect(fixed).toMatchObject({
        amount: "54.00 CHF",
        book: "Haushalt",
        note: "Twint",
      });
      const inBook = await ok("list_settlements", { book: "Haushalt" });
      expect(inBook.payments).toHaveLength(1);
      const across = await ok("update_settlement", { id: paid.id, book: null });
      expect(across.book).toBeUndefined();
    });

    it("refuses an amount that is not positive", async () => {
      const { ok, call } = await connect();
      const paid = await ok("record_settlement", { to: "Ben", amount: "45" });
      const reply = await call("update_settlement", {
        id: paid.id,
        amount: "0",
      });
      expect(reply.text).toContain("must be positive");
    });
  });

  describe("save_cost_book", () => {
    it("creates a book, changes it by name and archives it", async () => {
      const { ok, call } = await connect();
      const made = await ok("save_cost_book", {
        name: "Ferien",
        defaultSplit: "equal",
      });
      expect(made).toMatchObject({ name: "Ferien", defaultSplit: "equal" });
      const renamed = await ok("save_cost_book", {
        book: "ferien",
        name: "Ferien 2027",
        archived: true,
      });
      expect(renamed).toMatchObject({ name: "Ferien 2027", archived: true });
      expect((await ok("list_cost_books")).books).toHaveLength(3);
      const nameless = await call("save_cost_book", { taxRelevant: true });
      expect(nameless.text).toContain("name is required to create a cost book");
    });
  });

  describe("save_cost_tag", () => {
    it("creates a tag and renames it", async () => {
      const { ok } = await connect();
      const tag = await ok("save_cost_tag", { name: "Steuern", color: "red" });
      expect(tag).toMatchObject({ name: "Steuern", color: "red" });
      const renamed = await ok("save_cost_tag", {
        tag: "steuern",
        name: "Steuern 2026",
      });
      expect(renamed).toMatchObject({ id: tag.id, name: "Steuern 2026" });
      const { tags } = await ok("list_cost_tags");
      expect(tags.map((t: Json) => t.name)).toEqual(["Steuern 2026"]);
    });
  });

  describe("save_cost_budget", () => {
    it("sets a budget, changes it and shows a paused one apart", async () => {
      const { ok, call } = await connect();
      const budget = await ok("save_cost_budget", {
        book: "Haushalt",
        category: "groceries",
        period: "month",
        amount: "800",
      });
      expect(budget).toMatchObject({
        book: "Haushalt",
        category: "groceries",
        period: "month",
        budget: "800.00 CHF",
      });
      const status = await ok("get_budget_status");
      expect(status.budgets).toHaveLength(1);
      expect(status.inactive).toBeUndefined();
      const paused = await ok("save_cost_budget", {
        id: budget.id,
        amount: "900",
        category: null,
        active: false,
      });
      expect(paused).toMatchObject({ budget: "900.00 CHF", active: false });
      expect(paused.category).toBeUndefined();
      const after = await ok("get_budget_status");
      expect(after.budgets).toHaveLength(0);
      expect(after.inactive).toEqual([
        expect.objectContaining({ id: budget.id }),
      ]);
      const incomplete = await call("save_cost_budget", { book: "Haushalt" });
      expect(incomplete.text).toContain("period is required");
    });
  });

  describe("save_cost_recurrence", () => {
    it("sets up a recurring cost, changes its amount and pauses it", async () => {
      const { ok, call, day } = await connect();
      const made = await ok("save_cost_recurrence", {
        title: "Internet",
        amount: "59.90",
        category: "subscriptions",
        frequency: "monthly",
        startDate: day(10),
        book: "Haushalt",
        participants: ["Anna", "Ben"],
      });
      expect(made).toMatchObject({
        title: "Internet",
        amount: "59.90 CHF",
        book: "Haushalt",
        split: "equal",
        next: day(10),
      });
      const changed = await ok("save_cost_recurrence", {
        id: made.id,
        amount: "64.90",
        active: false,
      });
      expect(changed).toMatchObject({ amount: "64.90 CHF", status: "paused" });
      const { recurrences } = await ok("list_cost_recurrences");
      expect(recurrences).toHaveLength(1);
      const incomplete = await call("save_cost_recurrence", {
        title: "Miete",
        amount: "1",
      });
      expect(incomplete.text).toContain("category is required");
    });
  });

  describe("update_fuel_log", () => {
    it("corrects a fill: the amount in its own currency, the reading and the cost entry follow", async () => {
      const session = await connect();
      const { ok, day } = session;
      await createVehicle(session, "Familienauto", "ZH 000000");
      const fill = await ok("add_fuel_log", {
        vehicle: "Familienauto",
        date: day(-2),
        odometer: 42_000,
        quantity: 40,
        amount: "70",
        station: "Tankstelle Beispiel",
      });
      const fixed = await ok("update_fuel_log", {
        id: fill.id,
        odometer: 42_100,
        amount: "72.40",
        station: null,
      });
      expect(fixed).toMatchObject({
        id: fill.id,
        odometer: 42_100,
        amount: "72.40 CHF",
      });
      expect(fixed.station).toBeUndefined();
      const { costs } = await ok("list_costs", { category: "fuel" });
      expect(costs).toEqual([expect.objectContaining({ amount: "72.40 CHF" })]);
      const { readings } = await ok("list_odometer_readings", {
        vehicle: "Familienauto",
      });
      expect(readings).toEqual([
        expect.objectContaining({ value: 42_100, source: "fuel_log" }),
      ]);
    });
  });
});
