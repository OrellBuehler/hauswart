import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostBalances, CostsSummary } from "#lib/api/schemas/costs.ts";
import CostsSummaryCard from "./costs-summary.svelte";

const summary = (reviewNeededCount: number): CostsSummary => ({
  year: 2026,
  currency: "CHF",
  otherCurrencyCount: 0,
  expenseTotalMinor: 42000,
  equityTotalMinor: 0,
  byCategory: [],
  byMonth: [],
  byAsset: [],
  byDeductible: [],
  people: [],
  settlement: [],
  unassignedPayerCount: 0,
  reviewNeededCount,
});

const html = (count: number, reviewHref?: string, tagName?: string) =>
  render(CostsSummaryCard as never, {
    props: {
      summary: summary(count),
      balances: null,
      userId: "u1",
      balancesHref: "/costs/balances",
      reviewHref,
      tagName,
    } as never,
  }).body;

describe("costs summary", () => {
  it("links to the entries to review while the summary counts some", () => {
    const body = html(2, "/costs?book=all&review=1");
    expect(body).toContain("2 Einträge zu prüfen");
    expect(body).toContain('href="/costs?book=all&amp;review=1"');
  });

  it("says nothing when no entry waits for a review", () => {
    expect(html(0, "/costs?book=all&review=1")).not.toContain("zu prüfen");
  });

  it("leaves the link out where the list is on screen already", () => {
    expect(html(2)).not.toContain("zu prüfen");
  });

  it("says that the totals only cover the entries of the tag on screen", () => {
    expect(html(0, undefined, "Ferien")).toContain(
      "Die Ausgaben zählen nur Einträge mit dem Tag «Ferien». Der Saldo gilt weiterhin für alle Einträge.",
    );
    expect(html(0)).not.toContain("mit dem Tag");
  });

  const balanceOf = (balanceMinor: number): CostBalances =>
    ({
      book: null,
      currency: "CHF",
      people: [
        {
          userId: "u1",
          userName: "Anna Beispiel",
          paidMinor: 5000,
          shareMinor: 5000 - balanceMinor,
          sentMinor: 0,
          receivedMinor: 0,
          balanceMinor,
        },
      ],
      otherCurrencyCount: 0,
      unassignedPayerCount: 0,
      crossBookSettlements: null,
      suggestedPayments: [],
    }) as CostBalances;

  const phoneCard = (balances: CostBalances | null) => {
    const body = render(CostsSummaryCard as never, {
      props: {
        summary: summary(0),
        balances,
        userId: "u1",
        balancesHref: "/costs/balances?book=b1",
        bookName: "Haushalt",
      } as never,
    }).body.replace(/[\u00a0\u202f]/g, " ");
    return body.slice(
      body.indexOf("Ausgaben 2026"),
      body.indexOf("grid-cols-1"),
    );
  };

  it("leads from the phone card to the Saldo page, with where the person stands", () => {
    const card = phoneCard(balanceOf(2500));
    expect(card).toContain('href="/costs/balances?book=b1"');
    expect(card).toContain("Du bekommst CHF 25.00");
  });

  it("still leads there when the balance is not known or says nothing about the person", () => {
    expect(phoneCard(null)).toContain("Der Saldo konnte nicht geladen werden.");
    expect(phoneCard({ ...balanceOf(0), people: [] })).toContain(
      "Saldo und Ausgleich",
    );
  });

  it("names the book on large screens only, where the chips are further away", () => {
    const note = (props: object) => {
      const body = render(CostsSummaryCard as never, {
        props: {
          summary: summary(0),
          balances: null,
          userId: "u1",
          balancesHref: "/costs/balances",
          bookName: "Haushalt",
          ...props,
        } as never,
      }).body;
      return body.match(/<p class="([^"]*bg-muted[^"]*)"/)?.[1];
    };
    expect(note({})).toContain("max-lg:hidden");
    expect(note({ tagName: "Ferien" })).not.toContain("max-lg:hidden");
    expect(note({ asset: { name: null } })).not.toContain("max-lg:hidden");
  });
});
