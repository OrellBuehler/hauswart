import { describe, expect, it } from "vitest";
import { useMcp } from "./test-harness";

const SCOPES = ["read", "write", "costs:write"] as const;

describe("settlement tools: only the receiver records a payment", () => {
  const mcp = useMcp();

  async function household() {
    const s = await mcp.connect({ scopes: [...SCOPES] });
    const asBen = await s.attach(s.ben, { scopes: [...SCOPES] });
    await s.ok("create_cost", {
      title: "Einkauf",
      amount: "100.00",
      category: "groceries",
      book: "Haushalt",
    });
    return { ...s, asBen };
  }

  it("tells the assistant of a member who receives nothing why the payment is refused", async () => {
    const { asBen } = await household();
    const reply = await asBen.call("record_settlement", {
      from: "Ben",
      to: "Anna",
      amount: "20.00",
    });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("Error [forbidden]");
    expect(reply.text).toContain("receives a payment");
  });

  it("lets the receiver record it, and an administrator record any", async () => {
    const { asBen, ok, ben } = await household();
    const theirs = await asBen.ok("record_settlement", {
      from: "Anna",
      to: "me",
      amount: "5.00",
    });
    expect(theirs.to).toBe("Ben");
    const recorded = await ok("record_settlement", {
      from: "Ben",
      to: "me",
      amount: "20.00",
    });
    expect(recorded.to).toBe("Anna");
    const other = await ok("record_settlement", {
      from: "Anna",
      to: ben.id,
      amount: "5.00",
    });
    expect(other.to).toBe("Ben");
  });

  it("refuses a change or a move of the receiver the same way, and marks what may not be changed", async () => {
    const { asBen, ok } = await household();
    const paid = await ok("record_settlement", {
      from: "Ben",
      to: "me",
      amount: "20.00",
    });
    const change = await asBen.call("update_settlement", {
      id: paid.id,
      amount: "25.00",
    });
    expect(change.isError).toBe(true);
    expect(change.text).toContain("Error [forbidden]");
    const listed = await asBen.ok("list_settlements");
    expect(listed.payments[0].canEdit).toBe(false);
    const mineToo = await ok("list_settlements");
    expect(mineToo.payments[0]).not.toHaveProperty("canEdit");
  });

  it("marks a suggested payment the token's user may not record", async () => {
    const { asBen, ok } = await household();
    const theirs = await asBen.ok("get_balances");
    expect(theirs.suggestedPayments).toEqual([
      expect.objectContaining({ from: "Ben", to: "Anna", canRecord: false }),
    ]);
    const mine = await ok("get_balances");
    expect(mine.suggestedPayments[0]).not.toHaveProperty("canRecord");
  });

  it("says who may record in the description", async () => {
    const { client } = await household();
    const tools = (await client.listTools()).tools;
    for (const name of ["record_settlement", "update_settlement"]) {
      expect(tools.find((t) => t.name === name)?.description).toContain(
        "receives the payment",
      );
    }
  });
});
