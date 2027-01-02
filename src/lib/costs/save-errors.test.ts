import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { isKeyConflict, saveErrorMessage } from "./save-errors";

describe("the words for a failed save", () => {
  const noAnswer = () => new TypeError("Failed to fetch");
  const keyConflict = () =>
    new ApiError("conflict", "key used", {
      status: 409,
      details: { code: "idempotency_key_reused" },
    });

  it("says a save that got no answer can simply be tried again, since the key keeps it from being booked twice", () => {
    const message = saveErrorMessage(noAnswer());
    expect(message).toContain("Verbindung");
    expect(message).toContain("noch einmal");
    expect(message).not.toContain("Liste");
  });

  it("tells a receipt that got no answer that nothing is booked and where to look", () => {
    const message = saveErrorMessage(noAnswer(), "receipt");
    expect(message).toContain("Verbindung");
    expect(message).toContain("nichts gebucht");
    expect(message).toContain("Belege");
  });

  it("words a key that another entry or receipt used, and what to look at", () => {
    const conflict = keyConflict();
    expect(saveErrorMessage(conflict)).toContain("Liste");
    expect(saveErrorMessage(conflict, "receipt")).toContain("Belege");
    expect(saveErrorMessage(conflict)).not.toContain("Verbindung");
  });

  it("does not take any other 409 for a used key: it goes by the code the API gives", () => {
    for (const details of [
      { code: "suggestion_decided" },
      { code: "entry_tied" },
      { code: "receipt_task_closed", status: "done" },
      { fuelLogId: "f1" },
      undefined,
    ]) {
      const conflict = new ApiError("conflict", "x", { status: 409, details });
      const message = saveErrorMessage(conflict);
      expect(message, JSON.stringify(details)).not.toContain("Liste");
      expect(message).not.toBe(saveErrorMessage(keyConflict()));
      expect(saveErrorMessage(conflict, "receipt")).not.toContain("Belege");
    }
  });

  it("words an answer of the API like everywhere else", () => {
    expect(
      saveErrorMessage(
        new ApiError("rate_limited", "slow down", { status: 429 }),
      ),
    ).not.toContain("Verbindung");
    expect(saveErrorMessage(new Error("boom"))).not.toContain("Verbindung");
  });

  it("takes only a 409 for a key that is used up; every other failure keeps the key for the retry", () => {
    expect(isKeyConflict(keyConflict())).toBe(true);
    for (const details of [
      { code: "suggestion_decided" },
      { code: "entry_tied" },
      { code: "receipt_task_closed" },
      { fuelLogId: "f1" },
      undefined,
    ]) {
      expect(
        isKeyConflict(new ApiError("conflict", "x", { status: 409, details })),
      ).toBe(false);
    }
    expect(isKeyConflict(new ApiError("not_found", "x", { status: 404 }))).toBe(
      false,
    );
    expect(isKeyConflict(new ApiError("internal", "x", { status: 500 }))).toBe(
      false,
    );
    expect(isKeyConflict(noAnswer())).toBe(false);
    expect(isKeyConflict(new Error("boom"))).toBe(false);
  });
});
