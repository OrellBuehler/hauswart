import { describe, expect, it } from "vitest";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { newDraft } from "./form";
import {
  ACCEPT_MORE_FIELDS,
  BOOK_MORE_FIELDS,
  COST_MORE_FIELDS,
  FUEL_RECEIPT_MORE_FIELDS,
  QUICK_MORE_FIELDS,
  RECURRENCE_MORE_FIELDS,
  SETTLEMENT_MORE_FIELDS,
  acceptMoreFilled,
  acceptMoreSummary,
  bookMoreFilled,
  bookMoreSummary,
  costMoreFilled,
  costMoreSummary,
  fuelReceiptMoreFilled,
  hasMoreError,
  moreLine,
  quickMoreFilled,
  quickMoreSummary,
  recurrenceMoreFilled,
  recurrenceMoreSummary,
  settlementMoreFilled,
  settlementMoreSummary,
  type PaymentMoreContext,
} from "./more";
import { newQuickDraft, quickSplit } from "./quick";
import { newRecurrenceDraft } from "./recurrences";
import { emptySettlementDraft } from "./settlements";

const anna = { id: "u1", displayName: "Anna" };
const ben = { id: "u2", displayName: "Ben" };
const people = [anna, ben];
const userIds = people.map((p) => p.id);

function book(over: Partial<CostBook> = {}): CostBook {
  return {
    id: "b1",
    name: "Haushalt",
    slug: "haushalt",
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
  };
}

const flat = book();
const trip = book({ id: "b2", name: "Ferien", defaultSplitMode: "equal" });

const ctx: PaymentMoreContext = {
  household: "CHF",
  defaultPayer: "u1",
  people,
  bookMode: "ownership",
  taxApplies: false,
};

function fresh() {
  return newDraft({
    today: "2026-12-17",
    currency: "CHF",
    paidByUserId: "u1",
    userIds,
    books: [flat, trip],
  });
}

describe("moreLine", () => {
  it("joins the phrases and capitalises the first one", () => {
    expect(moreLine(["bezahlt von dir", "nach Eigentum geteilt"])).toBe(
      "Bezahlt von dir, nach Eigentum geteilt",
    );
  });

  it("leaves out what is not there", () => {
    expect(moreLine([false, "bezahlt von dir", undefined])).toBe(
      "Bezahlt von dir",
    );
    expect(moreLine([false])).toBe("");
  });
});

describe("hasMoreError", () => {
  it("is true when an error sits on a field of the section", () => {
    expect(hasMoreError({ payee: "zu lang" }, COST_MORE_FIELDS)).toBe(true);
    expect(hasMoreError({ title: "Pflicht" }, COST_MORE_FIELDS)).toBe(false);
    expect(hasMoreError({ notes: undefined }, COST_MORE_FIELDS)).toBe(false);
    expect(hasMoreError({}, COST_MORE_FIELDS)).toBe(false);
  });

  it("knows the fields of every form", () => {
    expect(hasMoreError({ shares: "x" }, RECURRENCE_MORE_FIELDS)).toBe(true);
    expect(hasMoreError({ dayOfMonth: "x" }, RECURRENCE_MORE_FIELDS)).toBe(
      true,
    );
    expect(hasMoreError({ participants: "x" }, QUICK_MORE_FIELDS)).toBe(true);
    expect(hasMoreError({ note: "x" }, SETTLEMENT_MORE_FIELDS)).toBe(true);
    expect(hasMoreError({ amountMinor: "x" }, SETTLEMENT_MORE_FIELDS)).toBe(
      false,
    );
    expect(hasMoreError({ tagIds: "x" }, ACCEPT_MORE_FIELDS)).toBe(true);
    expect(hasMoreError({ taxRelevant: "x" }, BOOK_MORE_FIELDS)).toBe(true);
    expect(hasMoreError({ name: "x" }, BOOK_MORE_FIELDS)).toBe(false);
  });
});

describe("the cost form", () => {
  const cases: {
    name: string;
    change: (draft: ReturnType<typeof fresh>) => void;
    filled: number;
    summary: string;
  }[] = [
    {
      name: "a new entry",
      change: () => {},
      filled: 0,
      summary: "Bezahlt von dir, nach Eigentum geteilt",
    },
    {
      name: "a refund",
      change: (d) => (d.refund = true),
      filled: 1,
      summary: "Rückerstattung, bezahlt von dir, nach Eigentum geteilt",
    },
    {
      name: "another currency",
      change: (d) => (d.currency = "EUR"),
      filled: 1,
      summary: "Bezahlt von dir, nach Eigentum geteilt, in EUR",
    },
    {
      name: "another person paid",
      change: (d) => (d.paidByUserId = "u2"),
      filled: 1,
      summary: "Bezahlt von Ben, nach Eigentum geteilt",
    },
    {
      name: "nobody paid",
      change: (d) => (d.paidByUserId = ""),
      filled: 1,
      summary: "Noch nicht bezahlt, nach Eigentum geteilt",
    },
    {
      name: "several payers",
      change: (d) => (d.payerMode = "several"),
      filled: 1,
      summary: "Mehrere Zahler, nach Eigentum geteilt",
    },
    {
      name: "an equal split among everybody",
      change: (d) => (d.splitMode = "equal"),
      filled: 1,
      summary: "Bezahlt von dir, gleich unter allen geteilt",
    },
    {
      name: "an equal split among one",
      change: (d) => {
        d.splitMode = "equal";
        d.participants = ["u2"];
      },
      filled: 1,
      summary: "Bezahlt von dir, gleich unter Ben geteilt",
    },
    {
      name: "a custom split",
      change: (d) => (d.splitMode = "custom"),
      filled: 1,
      summary: "Bezahlt von dir, individuell geteilt",
    },
    {
      name: "no split",
      change: (d) => (d.splitMode = "none"),
      filled: 1,
      summary: "Bezahlt von dir, nicht geteilt",
    },
    {
      name: "a payee, a note and a tag",
      change: (d) => {
        d.payee = "Beispiel Laden";
        d.notes = "Für die Feier";
        d.tagIds = ["t1"];
      },
      filled: 3,
      summary: "Bezahlt von dir, nach Eigentum geteilt",
    },
    {
      name: "a device, a room, a defect and a service entry",
      change: (d) => {
        d.assetId = "a1";
        d.roomId = "r1";
        d.defectId = "d1";
        d.serviceLogId = "s1";
      },
      filled: 4,
      summary: "Bezahlt von dir, nach Eigentum geteilt",
    },
    {
      name: "a switch set by hand",
      change: (d) => (d.countsAsExpense = !d.countsAsExpense),
      filled: 1,
      summary: "Bezahlt von dir, nach Eigentum geteilt",
    },
    {
      name: "a blank payee and note",
      change: (d) => {
        d.payee = "  ";
        d.notes = " ";
      },
      filled: 0,
      summary: "Bezahlt von dir, nach Eigentum geteilt",
    },
  ];

  it.each(cases)("$name", ({ change, filled, summary }) => {
    const draft = fresh();
    change(draft);
    expect(costMoreFilled(draft, ctx)).toBe(filled);
    expect(costMoreSummary(draft, ctx)).toBe(summary);
  });

  it("counts the tax class only where it means something", () => {
    const draft = fresh();
    draft.deductible = "maintenance";
    expect(costMoreFilled(draft, ctx)).toBe(0);
    expect(costMoreFilled(draft, { ...ctx, taxApplies: true })).toBe(1);
  });

  it("measures the split against the book the entry is in", () => {
    const draft = { ...fresh(), splitMode: "equal" as const };
    expect(costMoreFilled(draft, { ...ctx, bookMode: "equal" })).toBe(0);
  });

  it("names a person who is gone", () => {
    const draft = { ...fresh(), paidByUserId: "gone" };
    expect(costMoreSummary(draft, ctx)).toBe(
      "Bezahlt von Unbekannt, nach Eigentum geteilt",
    );
  });

  it("is not thrown off by an archived person not being ticked", () => {
    const archived = { id: "u3", displayName: "Cleo", archived: true };
    const draft = { ...fresh(), splitMode: "equal" as const };
    expect(
      costMoreSummary(draft, { ...ctx, people: [...people, archived] }),
    ).toBe("Bezahlt von dir, gleich unter allen geteilt");
  });
});

describe("the recurring cost form", () => {
  const draft = () =>
    newRecurrenceDraft({
      today: "2026-12-17",
      currency: "CHF",
      paidByUserId: "u1",
      userIds,
      books: [flat],
    });

  it("starts with nothing in the section", () => {
    expect(recurrenceMoreFilled(draft(), ctx)).toBe(0);
    expect(recurrenceMoreSummary(draft(), ctx)).toBe(
      "Bezahlt von dir, nach Eigentum geteilt",
    );
  });

  it("counts the rhythm fields that are not the start", () => {
    const d = draft();
    d.interval = "3";
    d.endDate = "2027-12-31";
    expect(recurrenceMoreFilled(d, ctx)).toBe(2);
  });

  it("counts a day only when it differs from the start date's", () => {
    const d = draft();
    d.dayOfMonth = "17";
    d.dayTouched = true;
    expect(recurrenceMoreFilled(d, ctx)).toBe(0);
    d.dayOfMonth = "31";
    expect(recurrenceMoreFilled(d, ctx)).toBe(1);
  });

  it("names a refund and another currency", () => {
    const d = draft();
    d.refund = true;
    d.currency = "EUR";
    expect(recurrenceMoreSummary(d, ctx)).toBe(
      "Rückerstattung, bezahlt von dir, nach Eigentum geteilt, in EUR",
    );
    expect(recurrenceMoreFilled(d, ctx)).toBe(2);
  });
});

describe("the dialog that books a bank suggestion", () => {
  const start = {
    paidByUserId: "u1",
    splitMode: "ownership" as const,
    participants: userIds,
    countsAsExpense: true,
    category: "groceries" as const,
    deductible: "unknown" as const,
    assetId: "",
    roomId: "",
    tagIds: [] as string[],
    notes: "",
  };
  const accept = { ...ctx, offeredAssetId: "" };

  it("starts with nothing in the section", () => {
    expect(acceptMoreFilled(start, accept)).toBe(0);
    expect(acceptMoreSummary(start, accept)).toBe(
      "Bezahlt von dir, nach Eigentum geteilt",
    );
  });

  it("does not count the device the bank offered", () => {
    expect(
      acceptMoreFilled(
        { ...start, assetId: "a1" },
        { ...accept, offeredAssetId: "a1" },
      ),
    ).toBe(0);
    expect(acceptMoreFilled({ ...start, assetId: "a2" }, accept)).toBe(1);
  });

  it("counts what the person changed", () => {
    expect(
      acceptMoreFilled(
        { ...start, paidByUserId: "u2", notes: "x", tagIds: ["t"] },
        accept,
      ),
    ).toBe(3);
    expect(acceptMoreSummary({ ...start, paidByUserId: "u2" }, accept)).toBe(
      "Bezahlt von Ben, nach Eigentum geteilt",
    );
  });
});

describe("the quick entry", () => {
  const quick = () =>
    newQuickDraft({
      today: "2026-12-17",
      bookId: "b1",
      paidByUserId: "u1",
      userIds,
      books: [flat, trip],
    });
  const quickCtx = (
    draft: ReturnType<typeof quick>,
    over: { book?: CostBook; receipt?: boolean } = {},
  ) => {
    const chosen = over.book ?? flat;
    return {
      defaultPayer: "u1",
      people,
      book: chosen,
      split: quickSplit(chosen, draft.participants, userIds, draft.notShared),
      today: "2026-12-17",
      receipt: over.receipt ?? false,
    };
  };

  it("starts with nothing in the section", () => {
    const d = quick();
    expect(quickMoreFilled(d, quickCtx(d))).toBe(0);
    expect(quickMoreSummary(d, quickCtx(d))).toBe(
      "Bezahlt von dir, nach Eigentum geteilt",
    );
  });

  it("says equal for a book that splits equally", () => {
    const d = { ...quick(), bookId: "b2" };
    expect(quickMoreSummary(d, quickCtx(d, { book: trip }))).toBe(
      "Bezahlt von dir, gleich unter allen geteilt",
    );
  });

  it("names who paid and who it is for", () => {
    const d = { ...quick(), paidByUserId: "u2", participants: ["u1"] };
    expect(quickMoreSummary(d, quickCtx(d))).toBe(
      "Bezahlt von Ben, gleich unter Anna geteilt",
    );
    expect(quickMoreFilled(d, quickCtx(d))).toBe(2);
  });

  it("says that nobody is chosen and that it is not shared", () => {
    const none = { ...quick(), participants: [] as string[] };
    expect(quickMoreSummary(none, quickCtx(none))).toBe(
      "Bezahlt von dir, niemand ausgewählt",
    );
    const notShared = { ...none, notShared: true };
    expect(quickMoreSummary(notShared, quickCtx(notShared))).toBe(
      "Bezahlt von dir, nicht geteilt",
    );
  });

  it("counts the rest of the section", () => {
    const d = {
      ...quick(),
      date: "2026-12-16",
      payee: "Beispiel Laden",
      title: "Einkauf",
      assetId: "a1",
      tagIds: ["t1"],
    };
    expect(quickMoreFilled(d, quickCtx(d, { receipt: true }))).toBe(6);
  });
});

describe("the form for a fuel receipt", () => {
  it("counts the book that was chosen and the note", () => {
    expect(fuelReceiptMoreFilled({ bookId: "", note: "" })).toBe(0);
    expect(fuelReceiptMoreFilled({ bookId: "", note: "   " })).toBe(0);
    expect(fuelReceiptMoreFilled({ bookId: "b1", note: "" })).toBe(1);
    expect(fuelReceiptMoreFilled({ bookId: "b1", note: "bar" })).toBe(2);
  });

  it("opens for an error on either of them, also the server's", () => {
    for (const field of ["bookId", "note"]) {
      expect(hasMoreError({ [field]: "x" }, FUEL_RECEIPT_MORE_FIELDS)).toBe(
        true,
      );
    }
    for (const field of ["odometer", "assetId", "fuelDate", "file"]) {
      expect(hasMoreError({ [field]: "x" }, FUEL_RECEIPT_MORE_FIELDS)).toBe(
        false,
      );
    }
  });
});

describe("the payment form", () => {
  const sctx = {
    household: "CHF",
    today: "2026-12-17",
    bookId: "b1",
    books: [flat, trip],
  };
  const start = () =>
    emptySettlementDraft({
      today: "2026-12-17",
      currency: "CHF",
      bookId: "b1",
    });

  it("starts with nothing in the section", () => {
    expect(settlementMoreFilled(start(), sctx)).toBe(0);
  });

  it("counts book, currency, date and note when they are not the start", () => {
    const d = {
      ...start(),
      bookId: "",
      currency: "EUR",
      date: "2026-12-01",
      note: "bar",
    };
    expect(settlementMoreFilled(d, sctx)).toBe(4);
  });

  it("says which books the payment counts in", () => {
    expect(settlementMoreSummary(start(), sctx)).toBe(
      "Gilt im Buch «Haushalt»",
    );
    expect(settlementMoreSummary({ bookId: "" }, sctx)).toBe(
      "Gilt für alle Bücher",
    );
  });
});

describe("the book form", () => {
  it("starts with nothing in the section", () => {
    const input = {
      icon: null,
      defaultSplitMode: "ownership" as const,
      taxRelevant: false,
      group: false,
    };
    expect(bookMoreFilled(input)).toBe(0);
    expect(bookMoreSummary(input)).toBe("Nach Eigentum geteilt");
  });

  it("measures the split against what the kind of book starts with", () => {
    const own = {
      icon: null,
      defaultSplitMode: "equal" as const,
      taxRelevant: false,
      group: true,
    };
    expect(bookMoreFilled(own)).toBe(0);
    expect(bookMoreSummary(own)).toBe("Gleich unter allen geteilt");
    expect(bookMoreFilled({ ...own, group: false })).toBe(1);
  });

  it("counts the symbol and the tax switch", () => {
    const input = {
      icon: "car",
      defaultSplitMode: "none" as const,
      taxRelevant: true,
      group: false,
    };
    expect(bookMoreFilled(input)).toBe(3);
    expect(bookMoreSummary(input)).toBe("Nicht geteilt, steuerrelevant");
  });
});
