import { describe, expect, it } from "vitest";
import { newDraft, type PolicyDraft } from "./form";
import { insuranceMore, insuranceMoreInvalid } from "./form-more";

const blank = newDraft({ today: "2026-10-11", currency: "CHF" });

const more = (over: Partial<PolicyDraft> = {}, currency = "CHF") =>
  insuranceMore({ draft: { ...blank, ...over }, currency });

describe("insuranceMore", () => {
  it("holds nothing in a fresh form and says how the policy ends", () => {
    expect(
      more({ title: "Hausrat", premium: "30", endDate: "2027-01-01" }),
    ).toEqual({ filled: 0, summary: "Verlängert sich automatisch" });
  });

  it("counts what differs from the default", () => {
    const result = more({
      policyNumber: "P-1",
      insurerContactId: "c1",
      assetIds: ["a1"],
      currency: "EUR",
      deductible: "200",
      renewal: "fixed",
      noticeMonths: "3",
      assistancePhone: "  ",
      showOnEmergency: true,
      notes: "Zusatz",
    });
    expect(result.filled).toBe(9);
    expect(result.summary).toBe("Läuft aus");
  });

  it("names the notice period only for a policy that renews", () => {
    expect(more({ noticeMonths: "1" }).summary).toBe(
      "Verlängert sich automatisch, Kündigungsfrist 1 Monat",
    );
    expect(more({ noticeMonths: " 3 " }).summary).toBe(
      "Verlängert sich automatisch, Kündigungsfrist 3 Monate",
    );
    expect(more({ noticeMonths: "x" }).summary).toBe(
      "Verlängert sich automatisch",
    );
  });

  it("takes the currency of the household as the default", () => {
    expect(more({ currency: "EUR" }, "EUR").filled).toBe(0);
  });
});

describe("insuranceMoreInvalid", () => {
  it("opens for an error inside, also one the server reports", () => {
    expect(insuranceMoreInvalid({ currency: "ungültig" })).toBe(true);
    expect(insuranceMoreInvalid({ deductibleMinor: "keine Zahl" })).toBe(true);
    expect(insuranceMoreInvalid({ cancellationNoticeMonths: "zu gross" })).toBe(
      true,
    );
  });

  it("stays closed for the essentials or an empty message", () => {
    expect(
      insuranceMoreInvalid({
        title: "x",
        premiumMinor: "y",
        startDate: "z",
        endDate: "w",
      }),
    ).toBe(false);
    expect(insuranceMoreInvalid({ notes: undefined })).toBe(false);
  });
});
