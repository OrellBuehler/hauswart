import { describe, expect, it } from "vitest";
import {
  lifeYearsError,
  lifeYearsHint,
  priceText,
  readPrice,
} from "./forecast-values";

describe("readPrice", () => {
  it("reads an amount, an empty field and nothing else", () => {
    expect(readPrice("1250.5", "CHF")).toEqual({ minor: 125050 });
    expect(readPrice("  ", "CHF")).toEqual({ minor: null });
    expect(readPrice("0", "CHF")).toEqual({ minor: 0 });
    for (const text of ["viel", "-5", "1.234", "99999999999999"]) {
      expect(readPrice(text, "CHF").error, text).toContain("Betrag");
    }
  });

  it("gives back what a stored amount is typed as", () => {
    expect(priceText(125050, "CHF")).toBe("1250.50");
    expect(priceText(null, "CHF")).toBe("");
    expect(priceText(undefined, "CHF")).toBe("");
  });
});

describe("the years of a device", () => {
  it("takes whole years from 1 to 100, or none", () => {
    expect(lifeYearsError(undefined)).toBeUndefined();
    expect(lifeYearsError(1)).toBeUndefined();
    expect(lifeYearsError(100)).toBeUndefined();
    for (const years of [0, 12.5, 101]) {
      expect(lifeYearsError(years), String(years)).toBeTruthy();
    }
  });

  it("says what is usual where that is known", () => {
    expect(lifeYearsHint(15)).toContain("15 Jahre");
    expect(lifeYearsHint(null)).not.toContain("üblich");
  });
});
