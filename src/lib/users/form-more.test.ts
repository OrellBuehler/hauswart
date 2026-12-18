import { describe, expect, it } from "vitest";
import { shareToBps, userMore, userMoreInvalid } from "./form-more";

const more = (over: Partial<Parameters<typeof userMore>[0]> = {}) =>
  userMore({
    share: "",
    locale: "de",
    defaultLocale: "de",
    creating: true,
    ...over,
  });

describe("shareToBps", () => {
  it.each([
    ["", null],
    ["  ", null],
    ["50", 5000],
    ["33,33", 3333],
    ["0", 0],
    ["100", 10000],
  ])("reads %j as %j", (input, expected) => {
    expect(shareToBps(input)).toBe(expected);
  });

  it.each(["abc", "-1", "101", "1e999"])("rejects %j", (input) => {
    expect(shareToBps(input)).toBeNaN();
  });
});

describe("userMore", () => {
  it("is empty for the defaults", () => {
    expect(more()).toEqual({ filled: 0, summary: "" });
  });

  it("counts another language of a new user", () => {
    expect(more({ locale: "en" }).filled).toBe(1);
  });

  it("does not count the language when editing, where it is not asked", () => {
    expect(more({ locale: "en", creating: false }).filled).toBe(0);
  });

  it("counts and names a typed share", () => {
    const result = more({ share: "40" });
    expect(result.filled).toBe(1);
    expect(result.summary).toContain("40");
  });

  it("counts a share that is not valid but names none", () => {
    expect(more({ share: "abc" })).toEqual({ filled: 1, summary: "" });
  });
});

describe("userMoreInvalid", () => {
  it("opens for the share and the language", () => {
    expect(userMoreInvalid({ ownershipBps: "x" })).toBe(true);
    expect(userMoreInvalid({ locale: "x" })).toBe(true);
  });

  it("stays closed for an error outside", () => {
    expect(userMoreInvalid({ username: "x", password: "x" })).toBe(false);
    expect(userMoreInvalid({ ownershipBps: undefined })).toBe(false);
  });
});
