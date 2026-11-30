import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import {
  costImportResultSchema,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { formatList } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  COLUMN_FIELDS,
  importFailure,
  newImportForm,
  withSheet,
} from "./import-form";
import { importErrorMessages } from "./import-labels";
import {
  BookingNotSent,
  bookingBlock,
  bookingRefusal,
  bookingWhat,
  clampOffset,
  currencyInput,
  defaultCurrencyNote,
  doneWording,
  failureClearsAnswer,
  footersNotListed,
  issueCounts,
  nextFocusRow,
  previewStale,
  sheetChoice,
  sheetsAfterFailure,
  yearRanges,
  type PageState,
} from "./import-page";

const NO_COLUMNS = Object.fromEntries(
  COLUMN_FIELDS.map((field) => [field, null]),
) as CostImportResult["mapping"]["columns"];

function result(over: Partial<CostImportResult> = {}): CostImportResult {
  return costImportResultSchema.parse({
    dryRun: true,
    file: {
      format: "csv",
      bytes: 100,
      sha256: "0".repeat(64),
      date1904: false,
      delimiter: ";",
    },
    sheets: [{ name: "csv", hidden: false, rows: 3 }],
    sheet: "csv",
    layout: "generic",
    headerRow: 1,
    columns: [],
    mapping: {
      columns: { ...NO_COLUMNS, date: 0, title: 1, amount: 2 },
      persons: { mode: "none", shareUnit: "amount", columns: [] },
      dateOrder: null,
      decimalSeparator: null,
    },
    dates: { order: null, needsOrder: false },
    amounts: { separator: null, needsSeparator: false },
    defaults: {
      bookId: "b1",
      paidByUserId: null,
      category: "other",
      currency: "CHF",
      splitMode: null,
    },
    rows: [],
    issues: [],
    issuesTruncated: false,
    preview: { offset: 0, limit: 200, total: 2 },
    counts: {
      rows: 2,
      empty: 0,
      footer: 0,
      valid: 2,
      invalid: 0,
      duplicates: 0,
      alreadyImported: 0,
      entryRows: 2,
      payments: 0,
      skipped: 0,
      skippedBy: {
        override: 0,
        invalid: 0,
        already_imported: 0,
        payments_skipped: 0,
        duplicate: 0,
      },
      entries: 2,
      severalPayers: 0,
      otherCurrency: 0,
      warnings: 0,
    },
    totals: [],
    unmatched: { categories: [], books: [], people: [] },
    mapped: { categories: [], books: [], people: [] },
    newTags: [],
    booked: null,
    ...over,
  });
}

const counts = (over: Partial<CostImportResult["counts"]>) => ({
  ...result().counts,
  ...over,
});

function state(over: Partial<PageState> = {}): PageState {
  const form = newImportForm("b1");
  return {
    result: result(),
    answeredForm: form,
    form,
    pending: false,
    waitSeconds: 0,
    failure: null,
    problem: undefined,
    currencyError: undefined,
    currencyUncommitted: false,
    ...over,
  };
}

describe("previewStale", () => {
  it("is fresh while the answer is the one for the form", () => {
    expect(previewStale(state())).toBe(false);
  });

  it("is stale while a request runs, the form changed or the currency is not committed", () => {
    expect(previewStale(state({ pending: true }))).toBe(true);
    expect(previewStale(state({ form: newImportForm("b2") }))).toBe(true);
    expect(previewStale(state({ currencyUncommitted: true }))).toBe(true);
  });
});

describe("bookingBlock", () => {
  it("lets a fresh answer with something to book be booked", () => {
    expect(bookingBlock(state())).toBeUndefined();
  });

  it.each<[string, Partial<PageState>, string]>([
    ["the budget wait", { pending: true, waitSeconds: 12 }, "waiting"],
    ["a request on its way", { pending: true }, "updating"],
    [
      "a failed preview",
      { failure: importFailure(new ApiError("rate_limited", "x")) },
      "failed",
    ],
    ["per-person columns the server would refuse", { problem: "x" }, "problem"],
    ["an invalid currency", { currencyError: "x" }, "currency"],
    [
      "a currency typed but not committed",
      { currencyUncommitted: true },
      "currency_pending",
    ],
    [
      "a form changed since the answer",
      { form: newImportForm("b2") },
      "updating",
    ],
    [
      "a file booked before",
      {
        result: result({
          counts: counts({
            entryRows: 0,
            entries: 0,
            skipped: 2,
            alreadyImported: 2,
          }),
        }),
      },
      "nothing_new",
    ],
    [
      "nothing to book",
      {
        result: result({
          counts: counts({ entryRows: 0, entries: 0, skipped: 2 }),
        }),
      },
      "nothing",
    ],
    ["no answer", { result: null }, "nothing"],
  ])("says why for %s", (_, over, reason) => {
    expect(bookingBlock(state(over))?.reason).toBe(reason);
  });

  it("names the seconds of the budget wait", () => {
    expect(bookingBlock(state({ pending: true, waitSeconds: 12 }))).toEqual({
      reason: "waiting",
      text: m.costs_import_waiting({ seconds: 12 }),
    });
  });
});

describe("failureClearsAnswer", () => {
  const refusal = (code: string, details: object = {}, status = 400) =>
    importFailure(
      new ApiError("invalid_request", "x", {
        status,
        details: { ...details, code },
      }),
    );

  it.each<[string, ReturnType<typeof importFailure>, boolean]>([
    ["an encrypted file", refusal("encrypted"), true],
    ["a file over 5 MiB", refusal("too_large", { limit: "file" }, 413), true],
    ["a sheet without a header row", refusal("no_header_row"), true],
    ["an unknown sheet", refusal("unknown_sheet"), true],
    [
      "a sheet over the row cap",
      refusal("too_many_rows", { limit: 5000 }),
      false,
    ],
    ["a sheet over the column cap", refusal("too_many_columns"), false],
    [
      "too many entries to book",
      refusal("too_large", { limit: "costs", max: 15000, entries: 16000 }, 413),
      false,
    ],
    ["a mapping the server refuses", refusal("mapping_invalid"), false],
    ["a busy importer", refusal("busy", {}, 503), false],
    ["no connection", importFailure(new TypeError("Failed to fetch")), false],
  ])("%s: %s", (_, failure, clears) => {
    expect(failureClearsAnswer(failure)).toBe(clears);
  });

  it("keeps sheet problems at the sheet, not the file", () => {
    expect(refusal("too_many_rows").fileProblem).toBe(false);
    expect(refusal("too_many_columns").fileProblem).toBe(false);
    expect(refusal("too_large", { limit: "costs" }, 413).fileProblem).toBe(
      false,
    );
    expect(refusal("too_large", { limit: "cells" }, 413).fileProblem).toBe(
      true,
    );
  });
});

describe("bookingRefusal", () => {
  it("sends nothing while rows have errors and they are not left out", () => {
    const withErrors = result({ counts: counts({ invalid: 3, valid: 0 }) });
    expect(bookingRefusal(withErrors, false)).toBe(
      m.costs_import_skip_invalid_needed({ count: 3 }),
    );
    expect(bookingRefusal(withErrors, true)).toBeUndefined();
    expect(bookingRefusal(result(), false)).toBeUndefined();
  });

  it("is an error of its own, so the dialog words it as it is", () => {
    const err = new BookingNotSent("x");
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("x");
  });
});

describe("bookingWhat", () => {
  it.each<[number, number, string]>([
    [5, 0, m.costs_import_n_entries({ count: 5 })],
    [0, 4, m.costs_import_n_payments({ count: 4 })],
    [
      5,
      4,
      m.costs_import_and({
        a: m.costs_import_n_entries({ count: 5 }),
        b: m.costs_import_n_payments({ count: 4 }),
      }),
    ],
    [0, 0, m.costs_import_n_entries({ count: 0 })],
  ])("%s entries and %s payments", (entries, payments, text) => {
    expect(bookingWhat(entries, payments)).toBe(text);
  });
});

describe("yearRanges", () => {
  it.each<[number[], string]>([
    [[2025], "2025"],
    [[2019, 2020, 2021, 2022, 2023, 2024, 2025], "2019–2025"],
    [[2024, 2025], "2024–2025"],
    [[2019, 2021], formatList(["2019", "2021"])],
    [
      [2015, 2016, 2017, 2020, 2022, 2023],
      formatList(["2015–2017", "2020", "2022–2023"]),
    ],
  ])("%j: %s", (years, text) => {
    expect(yearRanges(years)).toBe(text);
  });
});

describe("doneWording", () => {
  const YEAR = 2026;
  const done = (
    booked: {
      entries: number;
      payments: number;
      tagsCreated: number;
      years?: number[];
    },
    already = 0,
  ) =>
    result({
      dryRun: false,
      booked: { years: [YEAR], ...booked },
      counts: counts({ alreadyImported: already }),
    });

  it("says what was booked", () => {
    expect(
      doneWording(
        done({ entries: 3, payments: 1, tagsCreated: 0 }),
        false,
        YEAR,
      ),
    ).toEqual({
      wrote: true,
      title: m.costs_import_done_title({ what: bookingWhat(3, 1) }),
      description: m.costs_import_done_hint(),
    });
    expect(
      doneWording(
        done({ entries: 3, payments: 0, tagsCreated: 2 }),
        false,
        YEAR,
      ).description,
    ).toBe(m.costs_import_done_tags({ count: 2 }));
  });

  it("names the years when they are not just the current one, and where the list opens", () => {
    const wording = (years: number[], tagsCreated = 0) =>
      doneWording(
        done({ entries: 3, payments: 0, tagsCreated, years }),
        false,
        YEAR,
      ).description;
    expect(wording([2025])).toBe(m.costs_import_done_year({ year: "2025" }));
    expect(wording([2019, 2020, 2021, 2022, 2023, 2024, 2025])).toBe(
      m.costs_import_done_years({ years: "2019–2025", latest: "2025" }),
    );
    expect(wording([2019, 2021, 2026])).toBe(
      m.costs_import_done_years({
        years: formatList(["2019", "2021", "2026"]),
        latest: "2026",
      }),
    );
    expect(wording([2024, 2025], 2)).toBe(
      `${m.costs_import_done_years({ years: "2024–2025", latest: "2025" })} ${m.costs_import_done_tags({ count: 2 })}`,
    );
    expect(wording([YEAR])).toBe(m.costs_import_done_hint());
  });

  it("does not call a file booked before a failure", () => {
    expect(
      doneWording(
        done({ entries: 0, payments: 0, tagsCreated: 0, years: [] }, 4),
        false,
        YEAR,
      ),
    ).toEqual({
      wrote: false,
      title: m.costs_import_done_nothing_title(),
      description: m.costs_import_done_already({ count: 4 }),
    });
  });

  it("calls it booked after an answer that got lost, naming what the earlier attempt booked", () => {
    expect(
      doneWording(
        done({ entries: 0, payments: 0, tagsCreated: 0, years: [] }, 4),
        true,
        YEAR,
      ),
    ).toEqual({
      wrote: true,
      title: m.costs_import_done_booked_title(),
      description: m.costs_import_done_earlier({ count: 4 }),
    });
    expect(
      doneWording(
        done({ entries: 2, payments: 0, tagsCreated: 0 }, 4),
        true,
        YEAR,
      ),
    ).toEqual({
      wrote: true,
      title: m.costs_import_done_title({ what: bookingWhat(2, 0) }),
      description: m.costs_import_done_earlier({ count: 4 }),
    });
    expect(
      doneWording(
        done({ entries: 2, payments: 0, tagsCreated: 0, years: [2020] }, 4),
        true,
        YEAR,
      ).description,
    ).toBe(
      `${m.costs_import_done_year({ year: "2020" })} ${m.costs_import_done_earlier({ count: 4 })}`,
    );
  });
});

describe("clampOffset", () => {
  it.each<[number, number, number, number]>([
    [0, 99, 200, 0],
    [200, 450, 200, 200],
    [400, 99, 200, 0],
    [400, 250, 200, 200],
    [200, 0, 200, 0],
  ])("offset %s of %s rows in pages of %s: %s", (offset, total, size, out) => {
    expect(clampOffset(offset, total, size)).toBe(out);
  });
});

describe("currencyInput", () => {
  it.each<[string, { value?: string; error?: string }]>([
    ["eur", { value: "EUR" }],
    [" chf ", { value: "CHF" }],
    ["", { value: "" }],
    ["EU", { error: m.cost_currency_invalid() }],
    ["E1R", { error: m.cost_currency_invalid() }],
  ])("%j", (text, out) => {
    expect(currencyInput(text)).toEqual(out);
  });
});

describe("defaultCurrencyNote", () => {
  it("names the currency every amount takes, or the one rows without a currency take", () => {
    expect(defaultCurrencyNote(result())).toBe(
      m.costs_import_confirm_currency_all({ currency: "CHF" }),
    );
    expect(
      defaultCurrencyNote(
        result({
          mapping: {
            ...result().mapping,
            columns: { ...result().mapping.columns, currency: 3 },
          },
        }),
      ),
    ).toBe(m.costs_import_confirm_currency_rest({ currency: "CHF" }));
  });
});

describe("nextFocusRow", () => {
  it("leaves the focus alone while the decided row is still listed", () => {
    expect(nextFocusRow([4, 7, 9], { row: 7, index: 1 })).toBeUndefined();
  });

  it("moves it to the row now at that place, or the last one", () => {
    expect(nextFocusRow([4, 9], { row: 7, index: 1 })).toBe(9);
    expect(nextFocusRow([4], { row: 7, index: 1 })).toBe(4);
  });

  it("moves it to the heading when no row is left", () => {
    expect(nextFocusRow([], { row: 7, index: 0 })).toBeNull();
  });
});

describe("the issues and the total lines", () => {
  const issue = (row: number, over: Partial<CostImportRow> = {}) =>
    ({
      row,
      action: "entry",
      skipReason: null,
      summary: { date: null, title: "x", amountMinor: null, currency: null },
      entries: [],
      payment: null,
      duplicate: false,
      alreadyImported: false,
      errors: [],
      warnings: [],
      ...over,
    }) satisfies CostImportRow;
  const error = {
    code: "invalid_date",
    field: "date",
    message: "x",
    value: "x",
  } as const;
  const rounded = {
    code: "amount_rounded",
    field: "amount",
    message: "x",
    value: null,
  } as const;
  const footer = (row: number) =>
    issue(row, { action: "skip", skipReason: "footer" });

  it("counts neither the total lines nor rows that cannot stop anything among the rows to check", () => {
    const answer = result({
      issues: [
        issue(2, { action: "skip", skipReason: "invalid", errors: [error] }),
        issue(3, { warnings: [rounded] }),
        issue(4, { action: "skip", skipReason: "override", errors: [error] }),
        issue(5, {
          action: "skip",
          skipReason: "already_imported",
          alreadyImported: true,
          errors: [error],
        }),
        footer(9),
      ],
      counts: counts({ footer: 1 }),
    });
    expect(issueCounts(answer)).toEqual({ checks: 4, errors: 1, footers: 1 });
    expect(footersNotListed(answer)).toBe(false);
  });

  it("names the total lines in the summary only when the issues do not list them", () => {
    expect(footersNotListed(result({ counts: counts({ footer: 0 }) }))).toBe(
      false,
    );
    // The list was cut before the total lines at its end.
    expect(
      footersNotListed(
        result({
          issues: [issue(2, { warnings: [rounded] })],
          issuesTruncated: true,
          counts: counts({ footer: 2 }),
        }),
      ),
    ).toBe(true);
    expect(
      footersNotListed(
        result({
          issues: [footer(9), footer(10)],
          counts: counts({ footer: 2 }),
        }),
      ),
    ).toBe(false);
    expect(issueCounts(result({ issues: [footer(9)] }))).toEqual({
      checks: 0,
      errors: 0,
      footers: 1,
    });
  });
});

describe("the sheets on screen", () => {
  const sheets = [
    { name: "Kosten", hidden: false, rows: 9000 },
    { name: "Archiv", hidden: false, rows: 40 },
  ];
  const tooLong = importFailure(
    new ApiError("invalid_request", "x", {
      details: { code: "too_many_rows", limit: 5000, sheets, sheet: "Kosten" },
    }),
  );

  it("offers the other sheets when the first sheet of a new file is over the row cap", () => {
    const form = newImportForm("b1");
    // The first answer for the file is this refusal: there is no answer to keep, and the sheets come from the refusal.
    expect(failureClearsAnswer(tooLong)).toBe(false);
    const known = sheetsAfterFailure([], tooLong);
    expect(known).toEqual(sheets);
    // The header row was not the problem: only the sheet is offered.
    expect(
      sheetChoice({ result: null, failure: tooLong, knownSheets: known, form }),
    ).toEqual({ sheets, sheet: "Kosten", header: false });
    expect(tooLong.message).toBe(
      importErrorMessages.too_many_rows({ limit: 5000, sheets }),
    );
    // Picking the other sheet asks for it by name.
    expect(withSheet(form, "Archiv").sheet).toBe("Archiv");
    expect(
      sheetChoice({
        result: null,
        failure: tooLong,
        knownSheets: known,
        form: withSheet(form, "Archiv"),
      })?.sheet,
    ).toBe("Archiv");
  });

  it("keeps the sheets known when a refusal names none", () => {
    const busy = importFailure(
      new ApiError("internal", "x", { status: 503, details: { code: "busy" } }),
    );
    expect(sheetsAfterFailure(sheets, busy)).toBe(sheets);
  });

  it("offers nothing before anything named the sheets, except the header rows of a sheet without one", () => {
    const form = newImportForm("b1");
    const busy = importFailure(
      new ApiError("internal", "x", { status: 503, details: { code: "busy" } }),
    );
    expect(
      sheetChoice({ result: null, failure: busy, knownSheets: [], form }),
    ).toBeNull();
    const noHeader = importFailure(
      new ApiError("invalid_request", "x", {
        details: { code: "no_header_row", rows: [] },
      }),
    );
    expect(
      sheetChoice({ result: null, failure: noHeader, knownSheets: [], form }),
    ).toEqual({ sheets: [], sheet: undefined, header: true });
    expect(
      sheetChoice({
        result: result(),
        failure: null,
        knownSheets: result().sheets,
        form,
      }),
    ).toEqual({ sheets: result().sheets, sheet: "csv", header: true });
  });

  it("offers nothing when the only sheet is over a cap: there is nothing to pick", () => {
    const one = importFailure(
      new ApiError("invalid_request", "x", {
        details: {
          code: "too_many_rows",
          limit: 5000,
          sheets: sheets.slice(0, 1),
          sheet: "Kosten",
        },
      }),
    );
    expect(
      sheetChoice({
        result: null,
        failure: one,
        knownSheets: sheetsAfterFailure([], one),
        form: newImportForm("b1"),
      }),
    ).toBeNull();
  });
});
