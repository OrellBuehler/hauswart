import { describe, expect, it } from "vitest";
import { useMcp } from "./harness.ts";

describe("the activity log tool", () => {
  const mcp = useMcp();

  it("tells what was changed, by whom and how", async () => {
    const { ok, call, day } = await mcp.connect({
      scopes: ["read", "write", "costs:write"],
    });
    const cost = await ok("create_cost", {
      title: "Farbe",
      amount: "12.50",
      category: "other",
      date: day(0),
    });
    await ok("update_cost", { id: cost.id, amount: "13.00" });
    await ok("create_asset", { name: "Mixer" });

    const { entries } = await ok("list_activity", {
      type: "cost_entry",
      by: "me",
      via: "assistant",
      did: "updated",
    });
    expect(entries).toEqual([
      {
        id: expect.any(String),
        at: expect.any(String),
        by: "Anna",
        via: "assistant",
        token: expect.any(String),
        did: "updated",
        type: "cost_entry",
        entityId: cost.id,
        title: "Farbe",
        changes: [{ field: "amountMinor", from: "12.50 CHF", to: "13.00 CHF" }],
      },
    ]);
    const [created] = (
      await ok("list_activity", { entityId: cost.id, did: "created" })
    ).entries;
    expect(created.changes).toContainEqual({
      field: "shares",
      to: "Anna: 50%, Ben: 50%",
    });
    expect(await ok("list_activity", { id: created.id })).toEqual(created);
    expect((await ok("list_activity", { by: "Ben" })).entries).toEqual([]);

    const wrong = await call("list_activity", { type: "garden" });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("cost_entry");
  });
});
