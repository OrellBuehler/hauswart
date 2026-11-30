import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostImportRow } from "#lib/api/schemas/cost-import.ts";
import { formatMoney } from "#lib/format-money.ts";
import { m } from "#lib/paraglide/messages.js";
import ImportRow from "./import-row.svelte";

const people = new Map([
  ["u1", "Person Eins"],
  ["u2", "Person Zwei"],
]);
const books = new Map([["b1", "Haushalt"]]);

const entry = (over: Partial<CostImportRow["entries"][number]> = {}) => ({
  bookId: "b1",
  date: "2026-04-02",
  title: "Mietauto",
  amountMinor: 6000,
  currency: "CHF",
  category: "transport" as const,
  payee: null,
  notes: null,
  paidByUserId: "u1",
  splitMode: "custom" as const,
  participantIds: null,
  shareAmounts: null,
  parts: [
    { userId: "u1", amountMinor: 3000 },
    { userId: "u2", amountMinor: 3000 },
  ],
  countsAsExpense: true,
  deductible: "unknown" as const,
  tags: [],
  assetId: null,
  roomId: null,
  defectId: null,
  ...over,
});

const row = (over: Partial<CostImportRow> = {}): CostImportRow => ({
  row: 3,
  action: "entry",
  skipReason: null,
  summary: {
    date: "2026-04-02",
    title: "Mietauto",
    amountMinor: 10000,
    currency: "CHF",
  },
  entries: [entry()],
  payment: null,
  duplicate: false,
  alreadyImported: false,
  errors: [],
  warnings: [],
  ...over,
});

const html = (props: Record<string, unknown>) =>
  render(ImportRow as never, {
    props: {
      id: "r",
      people,
      books,
      override: undefined,
      onaction: () => {},
      ...props,
    } as never,
  }).body;

describe("ImportRow", () => {
  it("shows what an entry books: payer, book and each person's part", () => {
    const body = html({ row: row() });
    expect(body).toContain(m.costs_import_row_number({ row: 3 }));
    expect(body).toContain("Mietauto");
    expect(body).toContain(formatMoney(6000, "CHF"));
    expect(body).toContain(m.costs_import_paid_by({ name: "Person Eins" }));
    expect(body).toContain("Haushalt");
    expect(body).toContain(formatMoney(3000, "CHF"));
    expect(body).toContain(m.costs_import_action_auto());
  });

  it("lists one entry per payer when several people paid, and says so", () => {
    const body = html({
      row: row({
        entries: [entry(), entry({ amountMinor: 4000, paidByUserId: "u2" })],
        warnings: [
          { field: "payer", code: "several_payers", message: "x", value: null },
        ],
      }),
    });
    expect(body).toContain(m.costs_import_status_entries({ count: 2 }));
    expect(body).toContain(m.costs_import_paid_by({ name: "Person Zwei" }));
    expect(body).toContain(m.costs_import_row_several_payers());
  });

  it("offers to record a row that only looks like a payment as one", () => {
    const looks = row({
      warnings: [
        { field: null, code: "looks_like_payment", message: "x", value: null },
      ],
    });
    expect(html({ row: looks })).toContain(m.costs_import_action_payment());
  });

  it("offers to take back what the person decided for a row", () => {
    // With a payment decided the server no longer warns that the row looks like one: the decision itself offers the way back.
    const decided = html({
      row: row({
        action: "payment",
        entries: [],
        payment: {
          bookId: "b1",
          date: "2026-04-04",
          fromUserId: "u1",
          toUserId: "u2",
          amountMinor: 2500,
          currency: "CHF",
          note: null,
        },
      }),
      override: "payment",
    });
    expect(decided).toContain(
      m.costs_import_override_chosen({
        action: m.costs_import_action_payment(),
      }),
    );
    expect(decided).toContain(m.common_undo());
    expect(html({ row: row() })).not.toContain(m.common_undo());
  });

  it("says that an equal payment exists, not an entry, for a payment row", () => {
    const body = html({
      row: row({
        action: "skip",
        skipReason: "duplicate",
        duplicate: true,
        entries: [],
        payment: {
          bookId: "b1",
          date: "2026-04-03",
          fromUserId: "u2",
          toUserId: "u1",
          amountMinor: 5000,
          currency: "CHF",
          note: null,
        },
      }),
    });
    expect(body).toContain(m.costs_import_duplicate_flag_payment());
    expect(body).not.toContain(m.costs_import_duplicate_flag());
  });

  it("shows a payment between two people", () => {
    const body = html({
      row: row({
        action: "payment",
        entries: [],
        payment: {
          bookId: "b1",
          date: "2026-04-03",
          fromUserId: "u2",
          toUserId: "u1",
          amountMinor: 5000,
          currency: "CHF",
          note: "Zahlung",
        },
      }),
    });
    expect(body).toContain(
      m.costs_import_payment({ from: "Person Zwei", to: "Person Eins" }),
    );
    expect(body).toContain(formatMoney(5000, "CHF"));
  });

  it("words the errors of a row it leaves out, never the server's English", () => {
    const body = html({
      row: row({
        action: "skip",
        skipReason: "invalid",
        entries: [],
        errors: [
          {
            field: "amount",
            code: "amount_ambiguous",
            message: "The amount reads both ways",
            value: "1.234",
          },
          {
            field: "date",
            code: "invalid_date",
            message: "Not a date",
            value: "morgen",
          },
        ],
      }),
    });
    expect(body).toContain(m.costs_import_skip_invalid());
    expect(body).toContain(m.costs_import_row_amount_ambiguous());
    expect(body).toContain("«morgen»");
    expect(body).toContain(m.costs_import_row_invalid_date());
    expect(body).not.toContain("The amount reads both ways");
    expect(body).not.toContain("Not a date");
  });

  it("shows what a booked row cannot read as information, and offers no decision for it", () => {
    const body = html({
      row: row({
        action: "skip",
        skipReason: "already_imported",
        alreadyImported: true,
        entries: [],
        errors: [
          {
            field: "date",
            code: "invalid_date",
            message: "x",
            value: "morgen",
          },
        ],
        warnings: [
          {
            field: null,
            code: "imported_differently",
            message: "x",
            value: null,
          },
        ],
      }),
    });
    expect(body).toContain(m.costs_import_skip_already_imported());
    expect(body).toContain(m.costs_import_already_flag());
    expect(body).toContain(m.costs_import_already_errors_note());
    expect(body).toContain(m.costs_import_row_invalid_date());
    expect(body).toContain(m.costs_import_row_imported_differently());
    expect(body).not.toContain("text-destructive");
    expect(body).not.toContain(m.costs_import_action_auto());
  });

  it("shows a total line as information, with no decision", () => {
    const body = html({
      row: row({
        action: "skip",
        skipReason: "footer",
        entries: [],
        summary: {
          date: null,
          title: "Total",
          amountMinor: null,
          currency: null,
        },
      }),
    });
    expect(body).toContain(m.costs_import_footer_row());
    expect(body).not.toContain(m.costs_import_action_auto());
    expect(body).not.toContain("text-destructive");
  });
});
