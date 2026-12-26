import { describe, expect, it } from "vitest";
import { filterChips, type FilterNames } from "./filter-chips";
import { activeFilterCount, parseCostFilters } from "./filters";

const names: FilterNames = {
  person: (id) => (id === "u1" ? "Anna" : undefined),
  asset: (id) => (id === "a1" ? "Kaffeemaschine" : undefined),
  room: (id) => (id === "r1" ? "Küche" : undefined),
  defect: (id) => (id === "d1" ? "#3 Wasserhahn tropft" : undefined),
  tag: (id) => (id === "t1" ? "Ferien" : undefined),
};

const chips = (query: string) =>
  filterChips(parseCostFilters(new URLSearchParams(query), 2026), names);

describe("filterChips", () => {
  it("shows nothing for the book, the year and the search, which have their own place", () => {
    expect(chips("book=b1&year=2025&q=markt")).toEqual([]);
  });

  it("names every filter that is set, in the panel's order, and takes off only that one", () => {
    const query =
      "review=1&category=groceries&month=03&paidBy=u1&asset=a1&room=r1&defect=d1&tag=t1";
    const all = chips(query);
    expect(all.map((chip) => chip.text)).toEqual([
      "Zu prüfen",
      "Kategorie: Lebensmittel",
      "Monat: März",
      "Bezahlt von: Anna",
      "Gerät: Kaffeemaschine",
      "Raum: Küche",
      "Mangel: #3 Wasserhahn tropft",
      "Tag: Ferien",
    ]);
    const filters = parseCostFilters(new URLSearchParams(query), 2026);
    expect(activeFilterCount(filters)).toBe(all.length);
    for (const chip of all) {
      expect(activeFilterCount({ ...filters, ...chip.clear })).toBe(
        all.length - 1,
      );
    }
  });

  it("still offers to take off a filter whose name is not known", () => {
    expect(chips("asset=gone")).toEqual([
      { key: "asset", text: "Gerät", clear: { assetId: "" } },
    ]);
  });
});
