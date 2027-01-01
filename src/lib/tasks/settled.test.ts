import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import type { DUE_REASONS } from "#lib/api/enums.ts";
import { isDone, isSettled, isSettledConflict } from "./settled";

describe("what is left to do of the occurrence a task shows", () => {
  it.each<[(typeof DUE_REASONS)[number][] | null, boolean, boolean]>([
    [null, false, false],
    [[], false, false],
    [["never_completed"], false, false],
    [["period_satisfied"], false, false],
    [["completed"], true, true],
    [["completed", "bill_cancelled"], true, true],
    [["acknowledged"], true, true],
    [["skipped"], false, true],
  ])("%j: done %s, settled %s", (reasons, done, settled) => {
    const state = reasons && { reasons };
    expect([isDone(state), isSettled(state)]).toEqual([done, settled]);
  });

  it("knows the refusal of a note for a finished occurrence", () => {
    const conflict = (details?: unknown) =>
      new ApiError("conflict", "no", { details });
    expect(isSettledConflict(conflict({ code: "already_settled" }))).toBe(true);
    expect(isSettledConflict(conflict())).toBe(false);
    expect(isSettledConflict(new Error("no"))).toBe(false);
  });
});
