import { describe, expect, it } from "vitest";
import { samePhone } from "./labels";

describe("samePhone", () => {
  it("ignores how a number is typed", () => {
    expect(samePhone("0800 000 000", "0800000000")).toBe(true);
    expect(samePhone("+41 00 000 00 00", "+41 (00) 000-00-00")).toBe(true);
  });

  it("tells different numbers apart", () => {
    expect(samePhone("0800 000 000", "0800 000 001")).toBe(false);
    expect(samePhone("0800 000 000", null)).toBe(false);
  });
});
