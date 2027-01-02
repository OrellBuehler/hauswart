import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { m } from "#lib/paraglide/messages.js";
import CostForm from "./cost-form.svelte";

const book = (id: string, name: string, over: Partial<CostBook> = {}) =>
  ({
    id,
    name,
    icon: null,
    taxRelevant: false,
    defaultSplitMode: "equal",
    archivedAt: null,
    isDefault: id === "b1",
    group: false,
    ...over,
  }) as CostBook;
const anna = { id: "u1", displayName: "Anna", ownershipBps: 5_000 };
const ben = { id: "u2", displayName: "Ben", ownershipBps: 5_000 };

const entry = (over: Partial<CostEntry> = {}) =>
  ({
    id: "c1",
    bookId: "b1",
    bookName: "Haushalt",
    date: "2026-10-01",
    title: "Wocheneinkauf",
    amountMinor: 8_000,
    currency: "CHF",
    category: "groceries",
    splitMode: "custom",
    customSplitBy: "percent",
    shares: [
      { userId: "u1", shareBps: 3_000, amountMinor: 2_400 },
      { userId: "u2", shareBps: 7_000, amountMinor: 5_600 },
    ],
    paidByUserId: "u1",
    payers: [],
    countsAsExpense: true,
    deductible: "unknown",
    payee: null,
    notes: null,
    assetId: null,
    roomId: null,
    defectId: null,
    serviceLogId: null,
    fuelLogId: null,
    tags: [],
    ...over,
  }) as unknown as CostEntry;

const html = (props: Record<string, unknown> = {}) =>
  render(CostForm as never, {
    props: {
      rooms: [],
      assets: [],
      defects: [],
      people: [anna, ben],
      books: [book("b1", "Haushalt"), book("b2", "Auto")],
      tags: [],
      currency: "CHF",
      today: "2026-10-12",
      currentUserId: "u1",
      ...props,
    } as never,
  }).body;

/** The form up to the button that opens the optional fields, and what is behind it. */
function parts(body: string): { above: string; behind: string } {
  const at = body.indexOf(m.form_more());
  expect(at).toBeGreaterThan(0);
  return { above: body.slice(0, at), behind: body.slice(at) };
}
const has = (body: string, id: string) => body.includes(`id="${id}"`);

describe("CostForm", () => {
  it("starts a new entry without a category", () => {
    expect(html()).toContain(m.cost_category_choose());
  });

  it("asks who paid and how it is split before the optional fields", () => {
    const { above, behind } = parts(html());
    for (const id of [
      "cost-amount",
      "cost-title",
      "cost-category",
      "cost-date",
      "cost-book",
      "cost-payer",
      "cost-split-mode",
    ]) {
      expect(has(above, id), id).toBe(true);
    }
    for (const id of [
      "cost-payee",
      "cost-notes",
      "cost-refund",
      "cost-asset",
    ]) {
      expect(has(above, id), id).toBe(false);
      expect(has(behind, id), id).toBe(true);
    }
  });

  it("keeps both with the optional fields while there is one person only", () => {
    const { above, behind } = parts(html({ people: [anna] }));
    expect(has(above, "cost-payer")).toBe(false);
    expect(has(above, "cost-split-mode")).toBe(false);
    expect(has(behind, "cost-payer")).toBe(true);
    expect(has(behind, "cost-split-mode")).toBe(true);
  });

  it("offers the book only when there are several", () => {
    expect(has(html({ books: [book("b1", "Haushalt")] }), "cost-book")).toBe(
      false,
    );
  });

  it("opens an entry with its percentages in the same fields", () => {
    const { above } = parts(html({ entry: entry() }));
    expect(above).toContain(m.cost_split_percent());
    expect(above).toContain(m.cost_shares_person({ name: "Ben" }));
    expect(above).toContain('value="30"');
    expect(above).toContain('value="70"');
  });

  it("takes a receipt for a new entry only", () => {
    expect(html()).toContain(m.quick_receipt_file());
    expect(html({ entry: entry() })).not.toContain(m.quick_receipt_file());
  });
});
