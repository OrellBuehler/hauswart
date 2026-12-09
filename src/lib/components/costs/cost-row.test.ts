import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import CostRow from "./cost-row.svelte";

const cost: CostEntry = {
  id: "c1",
  bookId: "b1",
  bookName: "Wohnung",
  bookTaxRelevant: true,
  date: "2026-10-01",
  title: "Wasserhahn",
  amountMinor: 18950,
  currency: "CHF",
  category: "repair",
  assetId: null,
  assetName: null,
  roomId: null,
  roomName: null,
  defectId: null,
  defectNumber: null,
  defectTitle: null,
  serviceLogId: null,
  serviceLogTitle: null,
  payee: null,
  notes: null,
  paidByUserId: "u1",
  paidByName: "Anna Beispiel",
  splitMode: "ownership",
  shares: [],
  tags: [],
  countsAsExpense: true,
  deductible: "unknown",
  source: "manual",
  providerUrl: null,
  fuelLogId: null,
  reviewNeeded: false,
  reviewedAt: null,
  reviewedByUserId: null,
  receiptTaskId: null,
  financeLinked: false,
  recurrenceId: null,
  commentCount: 0,
  createdBy: "u1",
  createdAt: "2026-10-01T08:00:00.000Z",
  updatedAt: "2026-10-01T08:00:00.000Z",
};

const html = (props: Record<string, unknown>) =>
  render(CostRow as never, { props: { cost, ...props } as never }).body;

describe("CostRow", () => {
  it("opens the entry", () => {
    const body = html({});
    expect(body).toContain('href="/costs/c1"');
    expect(body).not.toContain('role="checkbox"');
  });

  it("is ticked instead of opened while the list is picked from", () => {
    const body = html({ selecting: true, selected: true });
    expect(body).not.toContain("href=");
    expect(body).toContain('role="checkbox"');
    expect(body).toContain("«Wasserhahn» auswählen");
    expect(body).toContain('aria-checked="true"');
    expect(body).toContain("Wasserhahn");
  });

  it("marks an entry that is waiting for a review", () => {
    expect(html({})).not.toContain("Zu prüfen");
    const body = html({ cost: { ...cost, reviewNeeded: true } });
    expect(body).toContain("Zu prüfen");
  });

  it("shows an entry that is not picked as unticked", () => {
    expect(html({ selecting: true })).toContain('aria-checked="false"');
  });

  it("names the payer, and each payer with what they paid when there are several", () => {
    const one = html({
      cost: {
        ...cost,
        payers: [
          {
            userId: "u1",
            participantId: null,
            name: "Anna Beispiel",
            outside: false,
            amountMinor: 18950,
            convertedAmountMinor: null,
          },
        ],
      },
    });
    expect(one).toContain("Anna Beispiel");
    expect(one).not.toContain("Mehrere Zahler");

    const several = html({
      cost: {
        ...cost,
        payers: [
          {
            userId: "u1",
            participantId: null,
            name: "Anna",
            outside: false,
            amountMinor: 10000,
            convertedAmountMinor: null,
          },
          {
            userId: null,
            participantId: "p1",
            name: "Carla",
            outside: true,
            amountMinor: 8950,
            convertedAmountMinor: null,
          },
        ],
      },
    });
    expect(several).toContain("Mehrere Zahler");
    expect(several).toContain("Anna");
    expect(several).toContain("Carla");
    expect(several).toContain("100.00");
    expect(several).toContain("89.50");
  });

  describe("in another currency", () => {
    const eur = {
      ...cost,
      currency: "EUR",
      amountMinor: 10000,
      exchangeRate: "0.9433",
      convertedAmountMinor: 9433,
      convertedCurrency: "CHF",
    };

    it("shows what it came to in the household currency", () => {
      const body = html({ cost: eur, household: "CHF" });
      expect(body).toContain("100.00");
      expect(body).toContain("94.33");
      expect(body).not.toContain("zählt nicht in den Salden");
    });

    it("says an entry without a rate does not count in the balances", () => {
      const body = html({
        cost: { ...eur, convertedAmountMinor: null, convertedCurrency: null },
        household: "CHF",
      });
      expect(body).toContain("zählt nicht in den Salden");
      expect(body).not.toContain("94.33");
    });

    it("leaves the mark out where the household currency is not known", () => {
      const body = html({
        cost: { ...eur, convertedAmountMinor: null, convertedCurrency: null },
      });
      expect(body).not.toContain("zählt nicht in den Salden");
    });
  });
});
