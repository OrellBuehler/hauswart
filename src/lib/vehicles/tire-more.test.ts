import { describe, expect, it } from "vitest";
import { newTireSetDraft, type TireSetDraft } from "./tire-form";
import { tireMoreFilled, tireMoreInvalid } from "./tire-more";

const blank = newTireSetDraft({
  season: "winter",
  today: "2026-10-11",
  size: "205/55 R16",
});

const draft = (over: Partial<TireSetDraft> = {}): TireSetDraft => ({
  ...blank,
  ...over,
});

describe("tireMoreFilled", () => {
  it("holds nothing in a fresh form, whatever the essentials say", () => {
    expect(
      tireMoreFilled(draft({ brand: "Beispiel", season: "summer" }), false),
    ).toBe(0);
  });

  it("counts what holds something", () => {
    const more = tireMoreFilled(
      draft({
        model: "Alpin",
        dot: "  ",
        treadDepth: "8",
        storageLocation: "Keller",
        storageContactId: "c1",
        purchasedOn: "2024-10-01",
        notes: "",
      }),
      false,
    );
    expect(more).toBe(5);
  });

  it("asks for the first tread depth only for a new set", () => {
    const input = draft({ treadDepth: "7.5", dot: "2321" });
    expect(tireMoreFilled(input, false)).toBe(2);
    expect(tireMoreFilled(input, true)).toBe(1);
  });
});

describe("tireMoreInvalid", () => {
  it("opens for an error inside, also one the server reports", () => {
    expect(tireMoreInvalid({ dot: "ungültig" })).toBe(true);
    expect(tireMoreInvalid({ treadDepthMm: "zu gross" })).toBe(true);
    expect(tireMoreInvalid({ purchasedOn: "kein Datum" })).toBe(true);
  });

  it("stays closed for the essentials or an empty message", () => {
    expect(tireMoreInvalid({ season: "x", size: "y", brand: "z" })).toBe(false);
    expect(tireMoreInvalid({ dot: undefined })).toBe(false);
    expect(tireMoreInvalid({})).toBe(false);
  });
});
