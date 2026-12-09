import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { hasCostFlags } from "./cost-flags";
import CostFlags from "./cost-flags.svelte";

type Flags = Pick<
  CostEntry,
  "amountMinor" | "countsAsExpense" | "source" | "reviewNeeded"
>;

const plain: Flags = {
  amountMinor: 1850,
  countsAsExpense: true,
  source: "manual",
  reviewNeeded: false,
};

const html = (over: Partial<Flags>) =>
  render(CostFlags as never, {
    props: { cost: { ...plain, ...over } } as never,
  }).body;

describe("cost flags", () => {
  it("shows nothing for an ordinary entry", () => {
    expect(hasCostFlags(plain)).toBe(false);
    expect(html({})).not.toContain("<span");
  });

  it("marks an entry that still has to be reviewed", () => {
    expect(hasCostFlags({ ...plain, reviewNeeded: true })).toBe(true);
    const body = html({ reviewNeeded: true });
    expect(body).toContain("Zu prüfen");
    expect(body).toContain("border-warning");
  });

  it("puts the review mark before the other badges", () => {
    const body = html({ reviewNeeded: true, amountMinor: -500 });
    expect(body.indexOf("Zu prüfen")).toBeGreaterThan(-1);
    expect(body.indexOf("Zu prüfen")).toBeLessThan(
      body.indexOf("Rückerstattung"),
    );
  });

  it("calls an entry a recurring cost booked recurring, not imported", () => {
    expect(hasCostFlags({ ...plain, source: "recurring" })).toBe(true);
    const body = html({ source: "recurring" });
    expect(body).toContain("Wiederkehrend");
    expect(body).not.toContain("Aus Finanz-App");
    expect(html({ source: "finance_bill" })).toContain("Aus Finanz-App");
  });

  it("keeps the other badges as they were", () => {
    expect(hasCostFlags({ ...plain, amountMinor: -1 })).toBe(true);
    expect(hasCostFlags({ ...plain, countsAsExpense: false })).toBe(true);
    expect(hasCostFlags({ ...plain, source: "finance_bill" })).toBe(true);
    expect(html({ source: "finance_bill" })).not.toContain("Zu prüfen");
  });

  describe("an entry in another currency without a rate", () => {
    const usd = {
      ...plain,
      currency: "USD",
      convertedAmountMinor: null,
      convertedCurrency: null,
    };
    const withHousehold = (cost: object, household = "CHF") =>
      render(CostFlags as never, {
        props: { cost, household } as never,
      }).body;

    it("is marked as not counting in the balances", () => {
      expect(hasCostFlags(usd, "CHF")).toBe(true);
      expect(withHousehold(usd)).toContain("zählt nicht in den Salden");
    });

    it("is not marked when the page does not know the household currency, or the entry has a rate or none is needed", () => {
      expect(hasCostFlags(usd)).toBe(false);
      expect(hasCostFlags({ ...plain, currency: "CHF" }, "CHF")).toBe(false);
      const rated = {
        ...usd,
        convertedAmountMinor: 1_700,
        convertedCurrency: "CHF",
      };
      expect(hasCostFlags(rated, "CHF")).toBe(false);
      expect(withHousehold(rated)).not.toContain("zählt nicht");
    });
  });
});
