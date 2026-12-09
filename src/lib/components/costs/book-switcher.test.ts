import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { m } from "#lib/paraglide/messages.js";
import BookSwitcher from "./book-switcher.svelte";

const book = (over: Partial<CostBook>): CostBook => ({
  id: "b1",
  name: "Wohnung",
  slug: "wohnung",
  icon: null,
  defaultSplitMode: "ownership",
  taxRelevant: false,
  archivedAt: null,
  sortOrder: 0,
  isDefault: true,
  entryCount: 0,
  settlementCount: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const html = (books: CostBook[]) =>
  render(BookSwitcher as never, {
    props: {
      books,
      value: "",
      hrefFor: (id: string) => `/costs?book=${id || "all"}`,
    } as never,
  }).body;

describe("BookSwitcher", () => {
  it("marks a group book with the word, so it is told apart from the household's", () => {
    const body = html([
      book({}),
      book({ id: "g1", name: "Skiweekend", isDefault: false, group: true }),
    ]);
    expect(body).toContain("Skiweekend");
    expect(body.split(m.costbook_badge_group())).toHaveLength(2);
  });

  it("marks no ordinary book as a group", () => {
    expect(html([book({})])).not.toContain(m.costbook_badge_group());
  });
});
