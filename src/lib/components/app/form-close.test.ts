import { describe, expect, it } from "vitest";
import { closeRequest } from "./form-close.ts";

describe("closing a form dialog", () => {
  it.each([
    { pending: true, dirty: true, asking: false, want: "ignore" },
    { pending: true, dirty: false, asking: false, want: "ignore" },
    { pending: false, dirty: false, asking: false, want: "close" },
    { pending: false, dirty: true, asking: false, want: "ask" },
    { pending: false, dirty: true, asking: true, want: "keep" },
  ] as const)(
    "pending $pending, dirty $dirty, asking $asking: $want",
    ({ want, ...state }) => {
      expect(closeRequest(state)).toBe(want);
    },
  );
});
