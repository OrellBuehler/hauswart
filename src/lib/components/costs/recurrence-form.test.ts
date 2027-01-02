import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import type { CostRecurrence } from "#lib/api/schemas/cost-recurrences.ts";
import { m } from "#lib/paraglide/messages.js";
import RecurrenceForm from "./recurrence-form.svelte";

const book = {
  id: "b1",
  name: "Wohnung",
  taxRelevant: false,
  defaultSplitMode: "equal",
  archivedAt: null,
  isDefault: true,
  group: false,
} as CostBook;

const anna = { id: "u1", displayName: "Anna", ownershipBps: 10_000 };
const ben = { id: "u2", displayName: "Ben", ownershipBps: 0 };

const recurrence = (currency: string): CostRecurrence =>
  ({
    id: "r1",
    bookId: "b1",
    bookName: "Wohnung",
    title: "Abo",
    amountMinor: 1_000,
    currency,
    category: "subscriptions",
    assetId: null,
    assetName: null,
    roomId: null,
    roomName: null,
    payee: null,
    notes: null,
    paidByUserId: "u1",
    paidByName: "Anna Beispiel",
    splitMode: "equal",
    shares: null,
    participantIds: null,
    tags: [],
    countsAsExpense: true,
    deductible: "unknown",
    frequency: "monthly",
    interval: 1,
    dayOfMonth: 1,
    startDate: "2026-01-01",
    endDate: null,
    nextDate: "2026-11-01",
    lastOccurrenceDate: null,
    active: true,
    lastError: null,
    createdBy: "u1",
    createdAt: "2026-01-01T08:00:00.000Z",
    updatedAt: "2026-01-01T08:00:00.000Z",
  }) as CostRecurrence;

const html = (currency: string, people = [anna]) =>
  render(RecurrenceForm as never, {
    props: {
      recurrence: recurrence(currency),
      rooms: [],
      assets: [],
      people,
      books: [book],
      tags: [],
      currency: "CHF",
      today: "2026-10-12",
      currentUserId: "u1",
    } as never,
  }).body;

describe("RecurrenceForm", () => {
  it("says an entry in another currency counts once a rate is entered on the entry, not that the form has one", () => {
    const body = html("EUR");
    expect(body).toContain(
      m.recurrence_currency_other_hint({ currency: "CHF" }),
    );
    expect(body).not.toContain(m.cost_currency_other_hint({ currency: "CHF" }));
  });

  it("says nothing about a rate in the household currency", () => {
    const body = html("CHF");
    expect(body).not.toContain(
      m.recurrence_currency_other_hint({ currency: "CHF" }),
    );
  });

  it("asks who pays and how it is split before the optional fields, once there are several people", () => {
    const above = (body: string) => body.slice(0, body.indexOf(m.form_more()));
    expect(above(html("CHF", [anna, ben]))).toContain('id="rec-split-mode"');
    expect(above(html("CHF", [anna, ben]))).toContain('id="rec-payer"');
    expect(above(html("CHF"))).not.toContain('id="rec-split-mode"');
    expect(html("CHF")).toContain('id="rec-split-mode"');
  });
});
