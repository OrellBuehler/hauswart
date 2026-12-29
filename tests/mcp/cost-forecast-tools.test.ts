import { describe, expect, it } from "vitest";
import { addDays, addMonths } from "#lib/dates.ts";
import { useMcp } from "./harness.ts";

const ALL = ["read", "write", "costs:write"] as const;

describe("the cost forecast", () => {
  const mcp = useMcp();

  it("keeps known and estimated amounts apart and leaves out what a person left out", async () => {
    const { ok, call, today } = await mcp.connect({ scopes: [...ALL] });
    await ok("save_cost_recurrence", {
      title: "Internet",
      amount: "50",
      category: "subscriptions",
      frequency: "monthly",
      startDate: addDays(today, 1),
    });
    const fridge = await ok("create_asset", {
      name: "Kühlschrank",
      installedDate: addDays(addMonths(today, -120), 30),
      replacementCost: "1500",
    });
    expect(fridge).toMatchObject({
      usualLifeYears: 10,
      replacementCost: "1500.00 CHF",
    });
    const task = await ok("create_task", {
      title: "Boiler entkalken",
      trigger: { type: "one_off", date: addDays(today, 20) },
      expectedCost: "180.50",
    });
    expect(task.expectedCost).toBe("180.50 CHF");

    const reply = await call("get_cost_forecast");
    expect(reply.summary).toMatch(
      /: 2280\.50 CHF, of which 600\.00 CHF known and 1680\.50 CHF estimated\.$/,
    );
    const forecast = await ok("get_cost_forecast");
    expect(
      forecast.counted.map((c: { title: string; certainty: string }) => [
        c.title,
        c.certainty,
      ]),
    ).toEqual([
      ["Internet", "known"],
      ["Boiler entkalken", "estimated"],
      ["Kühlschrank", "estimated"],
    ]);

    await ok("decide_cost_forecast", {
      source: "replacement",
      ref: fridge.id,
      choice: "exclude",
    });
    const after = await ok("get_cost_forecast");
    expect(after.estimated).toBe("180.50 CHF");
    expect(after.notCounted).toMatchObject([
      { state: "excluded", title: "Kühlschrank", decided: "exclude" },
    ]);
    await ok("decide_cost_forecast", {
      source: "replacement",
      ref: fridge.id,
      choice: null,
    });
    await ok("update_task", { id: task.id, expectedCost: null });
    expect((await ok("get_cost_forecast")).estimated).toBe("1500.00 CHF");
  });
});
