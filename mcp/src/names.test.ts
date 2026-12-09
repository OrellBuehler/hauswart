import { describe, expect, it } from "vitest";
import { nameKey as serverKey } from "../../src/lib/costs/names";
import { nameKey, sameName } from "./names";

const composed = "Ünal";
const decomposed = "Ünal";

describe("the name comparison of the MCP server", () => {
  const samples = [
    "Ben",
    "  Ben ",
    "BEN",
    composed,
    decomposed,
    "ÜNAL",
    "ünal",
    "Straße",
    "STRASSE",
    "İstanbul",
    "",
  ];

  it("gives the keys the app gives them (mirrored: the server's modules stay out of mcp/)", () => {
    for (const name of samples) expect(nameKey(name)).toBe(serverKey(name));
  });

  it("calls composed and decomposed names, in any case, the same", () => {
    expect(composed).not.toBe(decomposed);
    expect(sameName(composed, decomposed)).toBe(true);
    expect(sameName(composed, "  ÜNAL ")).toBe(true);
    expect(sameName("Ben", "Bent")).toBe(false);
    expect(sameName(null, "Ben")).toBe(false);
    expect(sameName(undefined, "")).toBe(false);
  });
});
