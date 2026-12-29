import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  activityPath,
  activityQuery,
  parseActivityFilters,
} from "./filters.ts";

const parse = (query: string) =>
  parseActivityFilters(new URLSearchParams(query));

describe("the filters of the activity log", () => {
  it("reads the address and writes it again", () => {
    const query =
      "q=Ofen&entityId=a1&entityType=asset&actorId=u1&area=assets&action=updated&source=web&from=2026-01-01&to=2026-01-31";
    const filters = parse(query);
    expect(activityPath(filters)).toBe(`activity?${query}`);
    expect(activityQuery(filters)).toEqual(
      Object.fromEntries(new URLSearchParams(query)),
    );
    expect(activeFilterCount(filters)).toBe(6);
  });

  it("drops what it does not know", () => {
    const filters = parse("area=garden&action=x&source=&from=gestern&q=%20");
    expect(activityQuery(filters)).toEqual({});
    expect(activityPath(filters)).toBe("activity");
    expect(activeFilterCount(filters)).toBe(0);
  });
});
