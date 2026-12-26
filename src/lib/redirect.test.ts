import { describe, expect, it } from "vitest";
import { safeRedirectTo } from "./redirect";

describe("safeRedirectTo", () => {
  it("keeps same-origin relative paths", () => {
    expect(safeRedirectTo("/admin/users")).toBe("/admin/users");
    expect(safeRedirectTo("/a?b=1&c=2#x")).toBe("/a?b=1&c=2#x");
  });

  it("falls back to / for missing values", () => {
    expect(safeRedirectTo(null)).toBe("/");
    expect(safeRedirectTo(undefined)).toBe("/");
    expect(safeRedirectTo("")).toBe("/");
  });

  it("rejects external and tricky targets", () => {
    for (const bad of [
      "//evil.com",
      "//evil.com/path",
      "https://evil.com",
      "http://evil.com/x",
      "javascript:alert(1)",
      "/\\evil.com",
      "\\\\evil.com",
      "evil.com",
      "/a\r\nSet-Cookie: x=1",
      "/\tfoo",
    ]) {
      expect(safeRedirectTo(bad), bad).toBe("/");
    }
  });
});
