import { beforeEach, describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { handOver, takeHandover } from "#lib/costs/handover.ts";
import { newQuickDraft } from "#lib/costs/quick.ts";
import { m } from "#lib/paraglide/messages.js";
import CostForm from "./cost-form.svelte";

const book = {
  id: "b1",
  name: "Haushalt",
  taxRelevant: false,
  defaultSplitMode: "equal",
  archivedAt: null,
  isDefault: true,
  group: false,
} as CostBook;
const USERS = ["u1", "u2"];

const html = () =>
  render(CostForm as never, {
    props: {
      rooms: [],
      assets: [],
      defects: [],
      people: USERS.map((id) => ({
        id,
        displayName: id === "u1" ? "Anna" : "Ben",
        ownershipBps: 5_000,
      })),
      books: [book],
      tags: [],
      currency: "CHF",
      today: "2026-10-12",
      currentUserId: "u1",
      defaults: { bookId: "b1" },
    } as never,
  }).body;

const input = (body: string, id: string) =>
  body.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

describe("CostForm for a new entry", () => {
  beforeEach(() => void takeHandover());

  it("starts without a category", () => {
    expect(html()).toContain(m.cost_category_choose());
  });

  it("starts with what was typed in the quick entry, once", () => {
    const file = new File(["%PDF-1.4"], "beleg.pdf", {
      type: "application/pdf",
    });
    handOver({
      draft: {
        ...newQuickDraft({
          today: "2026-10-12",
          bookId: "b1",
          paidByUserId: "u1",
          userIds: USERS,
          books: [book],
        }),
        amount: "48.20",
        category: "groceries",
        payee: "Muster Markt",
        date: "2026-10-10",
      },
      file,
      idempotencyKey: "k-12345678",
      unanswered: false,
    });

    const body = html();
    expect(input(body, "cost-amount")).toContain('value="48.20"');
    expect(input(body, "cost-title")).toContain('value="Muster Markt"');
    expect(input(body, "cost-payee")).toContain('value="Muster Markt"');
    expect(input(body, "cost-date")).toContain('value="2026-10-10"');
    expect(body).toContain(m.cost_category_groceries());
    expect(body).not.toContain(m.cost_category_choose());
    expect(body).toContain("beleg.pdf");

    expect(input(html(), "cost-amount")).not.toContain("48.20");
  });
});
