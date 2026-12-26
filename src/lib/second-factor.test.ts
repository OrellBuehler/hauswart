import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { isIpAddress } from "./passkeys";
import { secondFactorProblem } from "./second-factor";

describe("secondFactorProblem", () => {
  it("reads why the second step refused a sign-in, and nothing into other errors", () => {
    const refusal = (details: unknown) =>
      new ApiError("invalid_request", "no", { details });
    const cases: [unknown, string | undefined][] = [
      [refusal({ code: "second_factor_required" }), "second_factor_required"],
      [refusal({ code: "second_factor_invalid" }), "second_factor_invalid"],
      [refusal({ code: "something_new" }), undefined],
      [refusal(undefined), undefined],
      [new ApiError("invalid_credentials", "no"), undefined],
      [new TypeError("fetch failed"), undefined],
    ];
    for (const [err, expected] of cases) {
      expect(secondFactorProblem(err)).toBe(expected);
    }
  });
});

describe("isIpAddress", () => {
  it("tells names from addresses, for which browsers make no passkeys", () => {
    expect(["192.168.1.5", "[::1]"].map(isIpAddress)).toEqual([true, true]);
    expect(
      ["localhost", "home.example.org", "10.example.org"].map(isIpAddress),
    ).toEqual([false, false, false]);
  });
});
