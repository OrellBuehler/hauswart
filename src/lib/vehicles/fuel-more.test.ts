import { describe, expect, it } from "vitest";
import { newFuelDraft, type FuelDraft } from "./fuel-form";
import { fuelMore, fuelMoreInvalid, type FuelMoreInput } from "./fuel-more";

const blank = newFuelDraft({
  today: "2026-10-11",
  unit: "l",
  currency: "CHF",
  paidByUserId: "u1",
  userIds: ["u1", "u2"],
});

const input = (
  over: Partial<FuelDraft> = {},
  rest: Partial<FuelMoreInput> = {},
): FuelMoreInput => ({
  draft: { ...blank, ...over },
  blank,
  editing: false,
  showBook: true,
  free: false,
  currentUserId: "u1",
  payerName: "Anna",
  ...rest,
});

describe("fuelMore", () => {
  it("holds nothing in a fresh form and says who pays and how it is split", () => {
    expect(fuelMore(input({ amount: "50", quantity: "40" }))).toEqual({
      filled: 0,
      summary: "Bezahlt von dir, nach Eigentum geteilt",
    });
  });

  it("counts what differs from the start", () => {
    const more = fuelMore(
      input({
        unit: "kWh",
        station: "Beispiel-Tankstelle",
        notes: "  ",
        missedPrevious: true,
        paidByUserId: "u2",
        currency: "EUR",
        splitMode: "equal",
        bookId: "b2",
      }),
    );
    expect(more.filled).toBe(7);
    expect(more.summary).toBe("Bezahlt von Anna, gleichmässig geteilt");
  });

  it("ignores the book when it is not offered and the split of an existing fill", () => {
    const more = fuelMore(
      input(
        { bookId: "b2", splitMode: "custom", paidByUserId: "" },
        { editing: true, showBook: false, payerName: null },
      ),
    );
    expect(more).toEqual({ filled: 1, summary: "Noch von niemandem bezahlt" });
  });

  it("says nothing is booked for a free fill", () => {
    expect(fuelMore(input({}, { free: true })).summary).toBe(
      "Gratis, es wird nichts gebucht",
    );
  });
});

describe("fuelMoreInvalid", () => {
  it("opens for an error inside and not for one outside", () => {
    expect(fuelMoreInvalid({ currency: "x" })).toBe(true);
    expect(fuelMoreInvalid({ shares: "x" })).toBe(true);
    expect(fuelMoreInvalid({ bookId: "x" })).toBe(true);
    expect(
      fuelMoreInvalid({ amountMinor: "x", odometer: "x", date: "x" }),
    ).toBe(false);
    expect(fuelMoreInvalid({ currency: undefined })).toBe(false);
  });
});
