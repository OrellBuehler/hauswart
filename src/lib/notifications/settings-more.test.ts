import { describe, expect, it } from "vitest";
import { notifyMore, notifyMoreInvalid } from "./settings-more";

const more = (over: Partial<Parameters<typeof notifyMore>[0]> = {}) =>
  notifyMore({
    manual: "",
    quietOn: false,
    quietStart: "22:00",
    quietEnd: "07:00",
    ...over,
  });

describe("notifyMore", () => {
  it("is empty without quiet hours or a typed service", () => {
    expect(more()).toEqual({ filled: 0, summary: "" });
  });

  it("counts and names quiet hours", () => {
    const result = more({ quietOn: true });
    expect(result.filled).toBe(1);
    expect(result.summary).toContain("22:00");
    expect(result.summary).toContain("07:00");
  });

  it("counts a service typed but not added", () => {
    expect(more({ manual: " mobile_app_example_phone " })).toEqual({
      filled: 1,
      summary: "",
    });
  });

  it("names no hours while one end is missing", () => {
    expect(more({ quietOn: true, quietEnd: "" })).toEqual({
      filled: 1,
      summary: "",
    });
  });
});

describe("notifyMoreInvalid", () => {
  it("opens for an error of the service or the hours", () => {
    expect(notifyMoreInvalid({ manual: "bad" })).toBe(true);
    expect(notifyMoreInvalid({ quiet: "incomplete" })).toBe(true);
  });

  it("stays closed without one", () => {
    expect(notifyMoreInvalid({})).toBe(false);
    expect(notifyMoreInvalid({ manual: undefined })).toBe(false);
  });
});
