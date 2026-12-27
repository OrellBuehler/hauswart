import { describe, expect, it } from "vitest";
import { TREAD_WARNING_MM, isValidDot, parseDot, treadWarning } from "./tires";

describe("treadWarning", () => {
  it("keeps the limits in one place", () => {
    expect(TREAD_WARNING_MM).toEqual({ summer: 3, winter: 4, all_season: 4 });
  });

  it.each([
    ["summer", 3.5, false],
    ["summer", 3, false],
    ["summer", 2.9, true],
    ["winter", 4, false],
    ["winter", 3.9, true],
    ["winter", 8, false],
    ["all_season", 3.9, true],
    ["all_season", 4, false],
    ["winter", 0, true],
    ["winter", null, false],
    ["summer", undefined, false],
    ["summer", Number.NaN, false],
  ] as const)("%s at %s mm: %s", (season, depth, expected) => {
    expect(treadWarning(season, depth)).toBe(expected);
  });
});

describe("DOT codes", () => {
  it.each([
    ["2423", true, { week: 24, year: 2023 }],
    ["0100", true, { week: 1, year: 2000 }],
    ["5399", true, { week: 53, year: 2099 }],
    ["0023", false, null],
    ["5423", false, null],
    ["242", false, null],
    ["24234", false, null],
    ["24a3", false, null],
    ["", false, null],
  ])("%j: valid %s", (dot, valid, parsed) => {
    expect(isValidDot(dot)).toBe(valid);
    expect(parseDot(dot)).toEqual(parsed);
  });
});
