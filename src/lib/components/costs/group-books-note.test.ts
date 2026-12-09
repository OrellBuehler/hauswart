import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { m } from "#lib/paraglide/messages.js";
import GroupBooksNote from "./group-books-note.svelte";

const html = (props: Record<string, unknown>) =>
  render(GroupBooksNote as never, { props: props as never }).body;

describe("GroupBooksNote", () => {
  it("says nothing without a group book", () => {
    expect(
      html({ books: [{ group: false, archivedAt: null }] }).includes(
        m.costbook_group_not_offered(),
      ),
    ).toBe(false);
    expect(html({ books: [] })).not.toContain("<p");
  });

  it("says nothing for a group book that is archived: it is closed anyway", () => {
    expect(
      html({
        books: [{ group: true, archivedAt: "2026-01-01T00:00:00.000Z" }],
      }),
    ).not.toContain("<p");
  });

  it("says group books are not offered, and where an entry for one is made", () => {
    const books = [{ group: true, archivedAt: null }];
    const plain = html({ books });
    expect(plain).toContain(m.costbook_group_not_offered());
    expect(plain).not.toContain("href=");
    const withForm = html({ books, form: true });
    expect(withForm).toContain(m.costbook_group_use_form());
    expect(withForm).toContain('href="/costs/new"');
  });
});
