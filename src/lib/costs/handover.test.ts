import { describe, expect, it } from "vitest";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { buildCreateBody, newDraft } from "./form";
import { draftFromQuick, handOver, takeHandover } from "./handover";
import {
  buildQuickCostBody,
  newQuickDraft,
  withNotShared,
  withTicked,
  type QuickDraft,
} from "./quick";

const TODAY = "2026-10-11";
const USERS = ["u1", "u2", "u3"];

function book(over: Partial<CostBook>): CostBook {
  return {
    id: "b1",
    name: "Wohnung",
    slug: "wohnung",
    icon: "house",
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
  };
}

const books = [
  book({}),
  book({ id: "b2", name: "Haushalt", defaultSplitMode: "equal" }),
  book({ id: "b3", name: "Privat", defaultSplitMode: "none" }),
];

const quick = (bookId: string, over: Partial<QuickDraft> = {}): QuickDraft => ({
  ...newQuickDraft({
    today: TODAY,
    bookId,
    paidByUserId: "u1",
    userIds: USERS,
    books,
  }),
  ...over,
});

const full = (draft: QuickDraft) =>
  draftFromQuick(
    draft,
    newDraft({
      today: TODAY,
      currency: "CHF",
      paidByUserId: "u1",
      userIds: USERS,
      books,
      bookId: draft.bookId,
    }),
    { books, userIds: USERS },
  );

describe("a quick entry in the full form", () => {
  it("keeps everything that was typed", () => {
    expect(
      full(
        quick("b2", {
          amount: "12,50",
          category: "groceries",
          title: " Wocheneinkauf ",
          payee: "Dorfladen",
          date: "2026-10-09",
          paidByUserId: "u2",
          assetId: "a1",
          tagIds: ["t1", "t2"],
          financeSuggestionId: "s1",
        }),
      ),
    ).toMatchObject({
      bookId: "b2",
      amount: "12,50",
      category: "groceries",
      title: "Wocheneinkauf",
      payee: "Dorfladen",
      date: "2026-10-09",
      paidByUserId: "u2",
      assetId: "a1",
      tagIds: ["t1", "t2"],
      financeSuggestionId: "s1",
      currency: "CHF",
      refund: false,
    });
  });

  it("names an entry without a title after the payee, and leaves the title open without one", () => {
    expect(full(quick("b1", { payee: "Dorfladen" })).title).toBe("Dorfladen");
    expect(full(quick("b1", { category: "groceries" })).title).toBe("");
  });

  it("leaves the category open while none was chosen", () => {
    expect(full(quick("b1")).category).toBe("");
  });

  it("lets a category stay out of the expenses as the full form does", () => {
    const draft = full(quick("b1", { category: "mortgage_principal" }));
    expect(draft.countsAsExpense).toBe(false);
    expect(draft.countsTouched).toBe(false);
  });

  it("keeps the split of the book while the chips are as the book has them", () => {
    for (const [id, mode] of [
      ["b1", "ownership"],
      ["b2", "equal"],
      ["b3", "none"],
    ] as const) {
      expect(full(quick(id))).toMatchObject({
        splitMode: mode,
        splitTouched: false,
        participants: USERS,
      });
    }
  });

  it("keeps who the entry is for", () => {
    expect(full(withTicked(quick("b1"), ["u1", "u3"]))).toMatchObject({
      splitMode: "equal",
      splitTouched: true,
      participants: ["u1", "u3"],
    });
    expect(full(withTicked(quick("b3"), USERS))).toMatchObject({
      splitMode: "equal",
      splitTouched: true,
      participants: USERS,
    });
    expect(full(withNotShared(quick("b1")))).toMatchObject({
      splitMode: "none",
      splitTouched: true,
    });
  });

  it("does not guess when nobody is ticked: the full form asks too", () => {
    const draft = full({
      ...withTicked(quick("b1"), []),
      amount: "5",
      category: "gifts",
      title: "Blumen",
    });
    expect(draft).toMatchObject({ splitMode: "equal", participants: [] });
    expect(
      buildCreateBody(draft, USERS, books).errors.participantIds,
    ).toBeTruthy();
  });

  it("asks the server for the same entry as the quick entry", () => {
    for (const draft of [
      quick("b1"),
      withTicked(quick("b1"), ["u2"]),
      withNotShared(quick("b2")),
      withTicked(quick("b3"), USERS),
    ]) {
      const typed = { ...draft, amount: "12.", category: "dining" as const };
      const titled = { ...typed, title: "Pizza", payee: "Da Nino" };
      const fromQuick = buildQuickCostBody(titled, {
        currency: "CHF",
        userIds: USERS,
        books,
        categoryLabel: (category) => category,
      }).body;
      const fromFull = buildCreateBody(full(titled), USERS, books).body;
      expect(fromFull).toMatchObject({ ...fromQuick });
    }
  });
});

describe("putting a quick entry aside", () => {
  it("hands it over once", () => {
    const handover = {
      draft: quick("b1"),
      file: null,
      idempotencyKey: "k1",
      unanswered: false,
    };
    handOver(handover);
    expect(takeHandover()).toBe(handover);
    expect(takeHandover()).toBeNull();
  });
});
