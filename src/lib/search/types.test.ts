import { describe, expect, it } from "vitest";
import { groupHits, hitDetail, safeHitUrl, type SearchHit } from "./types";

const hit = (type: SearchHit["type"], id: string): SearchHit => ({
  type,
  id,
  title: id,
  snippet: "",
  url: `/x/${id}`,
});

describe("groupHits", () => {
  it("orders groups by type and drops empty ones", () => {
    const groups = groupHits([
      hit("task", "t"),
      hit("page", "p1"),
      hit("page", "p2"),
    ]);
    expect(groups.map((g) => g.type)).toEqual(["page", "task"]);
    expect(groups[0]!.items.map((i) => i.id)).toEqual(["p1", "p2"]);
  });
});

describe("hitDetail", () => {
  it("names the day and the amount of a cost before the text", () => {
    const cost = { amountMinor: 125000, currency: "CHF", date: "2026-05-02" };
    const parts = hitDetail({
      ...hit("cost", "c"),
      snippet: "Muster AG",
      cost,
    }).split(" · ");
    expect(parts).toHaveLength(3);
    expect(parts[0]).toContain("2026");
    expect(parts[1]).toContain("250.00");
    expect(parts[2]).toBe("Muster AG");
    expect(
      hitDetail({ ...hit("budget", "b"), cost: { ...cost, date: null } }),
    ).toBe(parts[1]);
    expect(hitDetail({ ...hit("room", "r"), snippet: "Text" })).toBe("Text");
    expect(hitDetail(hit("room", "r"))).toBe("");
  });
});

describe("safeHitUrl", () => {
  it("only follows app paths", () => {
    expect(safeHitUrl("/docs/a")).toBe("/docs/a");
    expect(safeHitUrl("//evil.example")).toBeNull();
    expect(safeHitUrl("https://evil.example")).toBeNull();
    expect(safeHitUrl("/\\evil")).toBeNull();
  });
});
