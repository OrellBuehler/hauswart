import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import {
  costImportColumnsInputSchema,
  costImportOptionsSchema,
  costImportResultSchema,
  type CostImportResult,
} from "#lib/api/schemas/cost-import.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  COLUMN_FIELDS,
  IMPORT_PAGE_SIZE,
  allAlreadyImported,
  answerFits,
  assignColumn,
  bookedListQuery,
  columnChoice,
  effectiveMapping,
  fileProblem,
  importBook,
  importFailure,
  importOptions,
  importQuestions,
  memberOfHeader,
  newImportForm,
  personsProblem,
  roleOfHeader,
  setPersonColumn,
  textsToResolve,
  withHeaderRow,
  withMapped,
  withPersonMode,
  withRowAction,
  withSheet,
  type ImportForm,
} from "./import-form";
import { importErrorMessages } from "./import-labels";

const MEMBERS = [
  { id: "u1", displayName: "Person Eins" },
  { id: "u2", displayName: "Person Zwei" },
];

const NO_COLUMNS = Object.fromEntries(
  COLUMN_FIELDS.map((field) => [field, null]),
) as CostImportResult["mapping"]["columns"];

/** An answer as the server gives it for a sheet `Datum | Titel | Betrag | Eins | Zwei` (the last two a person's share). */
function result(over: Partial<CostImportResult> = {}): CostImportResult {
  return costImportResultSchema.parse({
    dryRun: true,
    file: {
      format: "xlsx",
      bytes: 1234,
      sha256: "0".repeat(64),
      date1904: false,
      delimiter: null,
    },
    sheets: [
      { name: "Kosten", hidden: false, rows: 3 },
      { name: "Alt", hidden: true, rows: 1 },
    ],
    sheet: "Kosten",
    layout: "generic",
    headerRow: 1,
    columns: ["Datum", "Titel", "Betrag", "Person Eins", "Person Zwei"].map(
      (header, index) => ({
        index,
        letter: "ABCDE"[index],
        header,
        samples: [],
        kind: "text",
      }),
    ),
    mapping: {
      columns: { ...NO_COLUMNS, date: 0, title: 1, amount: 2 },
      persons: {
        mode: "share",
        shareUnit: "amount",
        columns: [
          { column: 3, role: "share", userId: "u1" },
          { column: 4, role: "share", userId: "u2" },
        ],
      },
      dateOrder: null,
      decimalSeparator: null,
    },
    dates: { order: "dmy", needsOrder: false },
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
    preview: { offset: 0, limit: IMPORT_PAGE_SIZE, total: 2 },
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

describe("the book rows without a book go to", () => {
  const book = (over: Partial<CostBook>): CostBook => ({
    id: "b1",
    name: "Wohnung",
    slug: "wohnung",
    icon: null,
    defaultSplitMode: "ownership",
    taxRelevant: false,
    archivedAt: null,
    sortOrder: 0,
    isDefault: false,
    entryCount: 0,
    settlementCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  });
  const home = book({ id: "b1", isDefault: true });
  const other = book({ id: "b2", name: "Auto" });
  const trip = book({ id: "g1", name: "Skiweekend", group: true });

  it("is the book the address names, else the default book", () => {
    expect(importBook([home, other], "b2")?.id).toBe("b2");
    expect(importBook([home, other], null)?.id).toBe("b1");
    expect(importBook([home, other], "gone")?.id).toBe("b1");
  });

  it("is never a group book: a spreadsheet names household members only and the server refuses one", () => {
    expect(importBook([home, trip], "g1")?.id).toBe("b1");
    const groupDefault = book({ id: "g2", group: true, isDefault: true });
    expect(importBook([groupDefault, other], null)?.id).toBe("b2");
    expect(importBook([groupDefault], null)).toBeUndefined();
  });
});

describe("the fields a column can hold", () => {
  it("are the columns of the options, persons aside", () => {
    expect([...COLUMN_FIELDS].sort()).toEqual(
      Object.keys(costImportColumnsInputSchema.shape).sort(),
    );
  });
});

describe("importOptions", () => {
  it("asks for the server's proposal of a new file, in the book on screen", () => {
    const options = importOptions(newImportForm("b1"));
    expect(options).toEqual({
      dryRun: true,
      defaults: { bookId: "b1" },
      payments: "settlement",
      includeDuplicates: false,
      preview: { offset: 0, limit: IMPORT_PAGE_SIZE },
    });
    expect(costImportOptionsSchema.safeParse(options).success).toBe(true);
    expect(importOptions(newImportForm()).defaults).toBeUndefined();
  });

  it("sends only what the person decided, and everything of it", () => {
    const form: ImportForm = {
      ...newImportForm("b1"),
      sheet: "Kosten",
      headerRow: 2,
      columns: { payee: 5, notes: null },
      persons: {
        mode: "paid_and_share",
        shareUnit: "percent",
        columns: [{ column: 3, role: "paid", userId: "u1" }],
      },
      dateOrder: "mdy",
      decimalSeparator: ",",
      defaults: {
        bookId: "b2",
        paidByUserId: null,
        category: "groceries",
        currency: "EUR",
        splitMode: "equal",
      },
      categoryMap: { Lebensmittel: "groceries" },
      bookMap: { Ferien: "b3" },
      personMap: { Pat: "u2" },
      payments: "skip",
      includeDuplicates: true,
      rowOverrides: { 12: "payment", 3: "skip" },
      offset: 50,
    };
    const options = importOptions(form, { dryRun: false, skipInvalid: true });
    expect(options).toEqual({
      dryRun: false,
      sheet: "Kosten",
      headerRow: 2,
      mapping: {
        columns: { payee: 5, notes: null },
        persons: {
          mode: "paid_and_share",
          shareUnit: "percent",
          columns: [{ column: 3, role: "paid", userId: "u1" }],
        },
        dateOrder: "mdy",
        decimalSeparator: ",",
      },
      defaults: {
        bookId: "b2",
        paidByUserId: null,
        category: "groceries",
        currency: "EUR",
        splitMode: "equal",
      },
      categoryMap: [{ text: "Lebensmittel", category: "groceries" }],
      bookMap: [{ text: "Ferien", bookId: "b3" }],
      personMap: [{ text: "Pat", userId: "u2" }],
      payments: "skip",
      includeDuplicates: true,
      skipInvalid: true,
      rowOverrides: [
        { row: 3, action: "skip" },
        { row: 12, action: "payment" },
      ],
      preview: { offset: 50, limit: IMPORT_PAGE_SIZE },
    });
    expect(costImportOptionsSchema.safeParse(options).success).toBe(true);
  });

  it("sends a currency only once it is a code, and no text a map cannot take", () => {
    const form: ImportForm = {
      ...newImportForm(),
      defaults: { currency: "EU" },
      categoryMap: { [" "]: "other", ["x".repeat(201)]: "other" },
    };
    const options = importOptions(form);
    expect(options.defaults).toBeUndefined();
    expect(options.categoryMap).toBeUndefined();
  });
});

describe("the mapping on screen", () => {
  it("is the answer's, with the person's changes over it", () => {
    const form = { ...newImportForm(), columns: { payee: 1, title: null } };
    const mapping = effectiveMapping(result(), form);
    expect(mapping.columns).toMatchObject({
      date: 0,
      title: null,
      amount: 2,
      payee: 1,
    });
    expect(mapping.persons.columns).toHaveLength(2);
    expect(columnChoice(mapping, 1)).toBe("payee");
    expect(columnChoice(mapping, 3)).toBe("person");
    expect(columnChoice(mapping, 9)).toBe("ignore");
  });

  it("fits the answer only while sheet and header row are the ones asked for", () => {
    expect(answerFits(result(), newImportForm())).toBe(true);
    expect(answerFits(result(), withSheet(newImportForm(), "Kosten"))).toBe(
      true,
    );
    expect(answerFits(result(), withSheet(newImportForm(), "Alt"))).toBe(false);
    expect(answerFits(result(), withHeaderRow(newImportForm(), 3))).toBe(false);
  });

  it("starts again for another sheet or header row, keeping the defaults", () => {
    const form: ImportForm = {
      ...newImportForm("b1"),
      columns: { payee: 3 },
      categoryMap: { Essen: "groceries" },
      rowOverrides: { 4: "skip" },
      offset: 50,
      includeDuplicates: true,
    };
    const sheet = withSheet(form, "Alt");
    expect(sheet).toMatchObject({
      sheet: "Alt",
      columns: {},
      categoryMap: {},
      rowOverrides: {},
      offset: 0,
      includeDuplicates: true,
      defaults: { bookId: "b1" },
    });
    const header = withHeaderRow(form, 0);
    expect(header).toMatchObject({
      headerRow: 0,
      columns: {},
      rowOverrides: {},
      offset: 0,
      categoryMap: { Essen: "groceries" },
    });
  });
});

describe("assignColumn", () => {
  const mapping = () => effectiveMapping(result(), newImportForm());
  const hints = (header: string) => ({ header, members: MEMBERS });

  it("moves a field to another column and frees the one it held", () => {
    const form = assignColumn(
      newImportForm(),
      mapping(),
      1,
      "payee",
      hints("Titel"),
    );
    expect(form.columns).toEqual({ title: null, payee: 1 });
    const after = effectiveMapping(result(), form);
    expect(columnChoice(after, 1)).toBe("payee");
  });

  it("takes a field to a column that held another one", () => {
    const form = assignColumn(
      newImportForm(),
      mapping(),
      0,
      "title",
      hints("Datum"),
    );
    expect(form.columns).toEqual({ date: null, title: 0 });
    const after = effectiveMapping(result(), form);
    expect(columnChoice(after, 0)).toBe("title");
    expect(columnChoice(after, 1)).toBe("ignore");
  });

  it("ignores a column", () => {
    const form = assignColumn(
      newImportForm(),
      mapping(),
      2,
      "ignore",
      hints("Betrag"),
    );
    expect(form.columns).toEqual({ amount: null });
  });

  it("takes a person's column for a field, the persons going as a whole", () => {
    const form = assignColumn(
      newImportForm(),
      mapping(),
      4,
      "notes",
      hints("Person Zwei"),
    );
    expect(form.columns).toEqual({ notes: 4 });
    expect(form.persons).toEqual({
      mode: "share",
      shareUnit: "amount",
      columns: [{ column: 3, role: "share", userId: "u1" }],
    });
  });

  it("drops the mode once no person's column is left", () => {
    let form = assignColumn(
      newImportForm(),
      mapping(),
      3,
      "ignore",
      hints("Person Eins"),
    );
    form = assignColumn(
      form,
      effectiveMapping(result(), form),
      4,
      "ignore",
      hints("Person Zwei"),
    );
    expect(form.persons).toEqual({
      mode: "none",
      shareUnit: "amount",
      columns: [],
    });
    expect(personsProblem(form.persons!)).toBeUndefined();
  });

  it("makes a column a person's, guessing member and role from the header", () => {
    const none = result({
      mapping: {
        ...result().mapping,
        persons: { mode: "none", shareUnit: "amount", columns: [] },
      },
    });
    const form = assignColumn(
      newImportForm(),
      effectiveMapping(none, newImportForm()),
      3,
      "person",
      hints("person eins"),
    );
    expect(form.persons).toEqual({
      mode: "share",
      shareUnit: "amount",
      columns: [{ column: 3, role: "share", userId: "u1" }],
    });
    const paid = assignColumn(
      newImportForm(),
      effectiveMapping(none, {
        ...newImportForm(),
        persons: { mode: "paid_and_share", shareUnit: "amount", columns: [] },
      }),
      4,
      "person",
      hints("Person Zwei bezahlt"),
    );
    expect(paid.persons?.columns).toEqual([
      { column: 4, role: "paid", userId: "u2" },
    ]);
  });

  it("leaves a person's column as it is when it is picked again", () => {
    const form = assignColumn(
      newImportForm(),
      mapping(),
      3,
      "person",
      hints("Person Eins"),
    );
    expect(form).toEqual({ ...newImportForm(), columns: {} });
  });
});

describe("the people's columns", () => {
  const mapping = () => effectiveMapping(result(), newImportForm());

  it("changes the member or role of a column", () => {
    const form = setPersonColumn(newImportForm(), mapping(), 4, {
      userId: null,
    });
    expect(form.persons?.columns).toEqual([
      { column: 3, role: "share", userId: "u1" },
      { column: 4, role: "share", userId: null },
    ]);
  });

  it.each<
    [
      "none" | "share" | "paid_and_share" | "net",
      { column: number; role: "share" | "paid" | "net"; userId: string }[],
      string,
      { column: number; role: string }[],
    ]
  >([
    [
      "share",
      [
        { column: 3, role: "share", userId: "u1" },
        { column: 4, role: "share", userId: "u2" },
      ],
      "net",
      [
        { column: 3, role: "net" },
        { column: 4, role: "net" },
      ],
    ],
    [
      "paid_and_share",
      [
        { column: 3, role: "paid", userId: "u1" },
        { column: 4, role: "share", userId: "u1" },
      ],
      "share",
      [{ column: 4, role: "share" }],
    ],
    [
      "net",
      [{ column: 3, role: "net", userId: "u1" }],
      "paid_and_share",
      [{ column: 3, role: "share" }],
    ],
    ["share", [{ column: 3, role: "share", userId: "u1" }], "none", []],
  ])("keeps from %s to %s what fits", (from, columns, to, kept) => {
    const form = withPersonMode(
      newImportForm(),
      { ...mapping(), persons: { mode: from, shareUnit: "amount", columns } },
      to as "none",
    );
    expect(form.persons?.mode).toBe(to);
    expect(
      form.persons?.columns.map(({ column, role }) => ({ column, role })),
    ).toEqual(kept);
  });

  it("needs a column once a mode is chosen, as the server does", () => {
    expect(
      personsProblem({ mode: "share", shareUnit: "amount", columns: [] }),
    ).toBe(m.costs_import_persons_need_columns());
    expect(
      personsProblem({
        mode: "net",
        shareUnit: "amount",
        columns: [{ column: 1, role: "share", userId: null }],
      }),
    ).toBe(m.costs_import_persons_role_mismatch());
    expect(
      personsProblem({ mode: "none", shareUnit: "amount", columns: [] }),
    ).toBeUndefined();
  });

  it("guesses a member only when one name stands in the header", () => {
    expect(memberOfHeader("Person Eins Anteil", MEMBERS)).toBe("u1");
    expect(memberOfHeader("Anteil", MEMBERS)).toBeNull();
    expect(
      memberOfHeader("Person", [
        { id: "a", displayName: "Person" },
        { id: "b", displayName: "Per" },
      ]),
    ).toBeNull();
    expect(roleOfHeader("Bezahlt", "share")).toBe("share");
    expect(roleOfHeader("Gezahlt", "paid_and_share")).toBe("paid");
    expect(roleOfHeader("Saldo", "net")).toBe("net");
    // Tricount: "Bezahlt für X" / "Paid for X" is what X bears, "Bezahlt von X" what X paid.
    expect(roleOfHeader("Bezahlt für Person Eins", "paid_and_share")).toBe(
      "share",
    );
    expect(roleOfHeader("Paid for Person Eins", "paid_and_share")).toBe(
      "share",
    );
    expect(roleOfHeader("Paid by Person Eins", "paid_and_share")).toBe("paid");
    expect(roleOfHeader("Bezahlt von Person Eins", "paid_and_share")).toBe(
      "paid",
    );
  });
});

describe("rows and texts", () => {
  it("decides single rows, and leaves them to the server again", () => {
    const form = withRowAction(newImportForm(), 7, "payment");
    expect(form.rowOverrides).toEqual({ 7: "payment" });
    expect(withRowAction(form, 7, "auto").rowOverrides).toEqual({});
  });

  it("maps a text, and unmaps it", () => {
    const map = withMapped({}, "Essen", "groceries");
    expect(map).toEqual({ Essen: "groceries" });
    expect(withMapped(map, "Essen", "")).toEqual({});
  });

  it("lists the open texts and those a map resolved, from the answer alone", () => {
    const answer = result({
      unmatched: {
        categories: [{ text: "Kino", count: 1 }],
        books: [],
        people: [{ text: "Pat", count: 2 }],
      },
      mapped: {
        categories: [{ text: "Essen", count: 4, category: "groceries" }],
        books: [{ text: "Ferien", count: 3, bookId: "b1" }],
        people: [],
      },
    });
    expect(textsToResolve(answer)).toEqual({
      categories: [
        { text: "Kino", count: 1, resolved: false },
        { text: "Essen", count: 4, resolved: true },
      ],
      books: [{ text: "Ferien", count: 3, resolved: true }],
      people: [{ text: "Pat", count: 2, resolved: false }],
    });
  });
});

describe("importQuestions", () => {
  it("asks for a sheet only when there are several", () => {
    expect(importQuestions(result(), newImportForm()).sheet).toBe(true);
    expect(
      importQuestions(
        result({ sheets: [{ name: "csv", hidden: false, rows: 3 }] }),
        newImportForm(),
      ).sheet,
    ).toBe(false);
  });

  it("asks for the date order while dates read both ways, and keeps asking once answered", () => {
    expect(importQuestions(result(), newImportForm()).dateOrder).toBe(false);
    expect(
      importQuestions(
        result({ dates: { order: null, needsOrder: true } }),
        newImportForm(),
      ).dateOrder,
    ).toBe(true);
    expect(
      importQuestions(result(), { ...newImportForm(), dateOrder: "mdy" })
        .dateOrder,
    ).toBe(true);
  });

  it("asks for the decimal separator while amounts read both ways, and keeps asking once answered", () => {
    expect(importQuestions(result(), newImportForm()).decimalSeparator).toBe(
      false,
    );
    expect(
      importQuestions(
        result({ amounts: { separator: null, needsSeparator: true } }),
        newImportForm(),
      ).decimalSeparator,
    ).toBe(true);
    expect(
      importQuestions(result(), { ...newImportForm(), decimalSeparator: "," })
        .decimalSeparator,
    ).toBe(true);
    expect(
      importQuestions(
        result({
          mapping: { ...result().mapping, decimalSeparator: "." },
          amounts: { separator: ".", needsSeparator: false },
        }),
        newImportForm(),
      ).decimalSeparator,
    ).toBe(true);
  });
});

describe("files and refusals", () => {
  it("does not send a file the server would refuse for its size", () => {
    expect(fileProblem({ size: 0 })).toBe(importErrorMessages.empty({}));
    expect(fileProblem({ size: 5 * 1024 * 1024 + 1 })).toBe(
      importErrorMessages.too_large({ limit: "file" }),
    );
    expect(fileProblem({ size: 5 * 1024 * 1024 })).toBeUndefined();
  });

  const refusal = (code: string, details: object, status = 400) =>
    new ApiError(status === 503 ? "internal" : "invalid_request", "x", {
      status,
      details: { ...details, code },
    });

  it("words a refusal by its code and says what helps", () => {
    const encrypted = importFailure(refusal("encrypted", {}));
    expect(encrypted).toMatchObject({
      code: "encrypted",
      message: m.costs_import_error_encrypted(),
      retry: false,
      fileProblem: true,
    });
    expect(importFailure(refusal("busy", {}, 503))).toMatchObject({
      code: "busy",
      retry: true,
      fileProblem: false,
    });
    expect(
      importFailure(refusal("mapping_invalid", { field: "defaults.bookId" })),
    ).toMatchObject({
      code: "mapping_invalid",
      message: m.costs_import_error_mapping_invalid({ field: m.cost_book() }),
      fileProblem: false,
    });
  });

  it("hands on the first rows when no header row was found", () => {
    const failure = importFailure(
      refusal("no_header_row", {
        rows: [
          { row: 1, cells: ["Wann", "Was"] },
          { row: 2, cells: ["2026-01-01", "Brot"] },
        ],
      }),
    );
    expect(failure.code).toBe("no_header_row");
    expect(failure.rows).toEqual([
      { row: 1, cells: ["Wann", "Was"] },
      { row: 2, cells: ["2026-01-01", "Brot"] },
    ]);
    expect(failure.sheets).toBeUndefined();
    const withSheets = importFailure(
      refusal("no_header_row", {
        rows: [],
        sheets: [
          { name: "Deckblatt", hidden: false, rows: 3 },
          { name: "Kosten", hidden: false, rows: 40 },
        ],
        sheet: "Deckblatt",
      }),
    );
    expect(withSheets.sheets).toEqual([
      { name: "Deckblatt", hidden: false, rows: 3 },
      { name: "Kosten", hidden: false, rows: 40 },
    ]);
    expect(withSheets.sheet).toBe("Deckblatt");
    // Any refusal that names the sheets offers them, not only this one.
    expect(
      importFailure(
        refusal("too_many_rows", {
          limit: 5000,
          sheets: [{ name: "Kosten", hidden: false, rows: 9000 }],
          sheet: "Kosten",
        }),
      ).sheets,
    ).toEqual([{ name: "Kosten", hidden: false, rows: 9000 }]);
    expect(
      importFailure(refusal("unknown_sheet", { sheets: ["A", "B"] })).sheets,
    ).toBeUndefined();
    expect(importFailure(refusal("no_header_row", { rows: "x" })).rows).toBe(
      undefined,
    );
  });

  it("words a request over the body limit, with or without its code", () => {
    expect(
      importFailure(
        new ApiError("invalid_request", "x", {
          status: 413,
          details: { code: "too_large", limit: "request" },
        }),
      ),
    ).toMatchObject({
      code: "too_large",
      message: importErrorMessages.too_large({ limit: "request" }),
      fileProblem: true,
    });
  });

  it("says that the server or a proxy refused an upload over its body limit", () => {
    const failure = importFailure(
      new ApiError("invalid_request", "Request body too large", {
        status: 413,
      }),
    );
    expect(failure).toMatchObject({
      code: "upload_refused",
      message: m.costs_import_error_upload_refused(),
      fileProblem: true,
    });
  });

  it("waits as long as a 429 says", () => {
    const failure = importFailure(
      new ApiError("rate_limited", "x", {
        details: { retryAfterSeconds: 12 },
      }),
    );
    expect(failure).toMatchObject({
      code: "rate_limited",
      retry: true,
      retryAfterSeconds: 12,
      message: m.costs_import_error_rate_limited({ seconds: 12 }),
    });
    expect(importFailure(new ApiError("rate_limited", "x")).message).toBe(
      m.costs_import_error_rate_limited_plain(),
    );
  });

  it("offers to try again when the server could not be reached", () => {
    expect(importFailure(new TypeError("Failed to fetch"))).toMatchObject({
      code: "network",
      retry: true,
    });
  });

  it("says that a booking whose answer got lost may have booked, and that again books nothing twice", () => {
    expect(
      importFailure(new TypeError("Failed to fetch"), { booking: true }),
    ).toMatchObject({
      code: "network",
      message: m.costs_import_error_booking_lost(),
      retry: true,
    });
  });
});

describe("after booking", () => {
  it("says when the same file was booked before", () => {
    const again = result({
      counts: {
        ...result().counts,
        entries: 0,
        entryRows: 0,
        alreadyImported: 2,
        skipped: 2,
      },
    });
    expect(allAlreadyImported(again)).toBe(true);
    expect(allAlreadyImported(result())).toBe(false);
  });

  const booked = (years: number[], over: Partial<CostImportResult> = {}) =>
    result({
      dryRun: false,
      booked: { entries: 2, payments: 0, tagsCreated: 0, years },
      ...over,
    });

  it("leads to the book the rows went to, or to every book when the file names books", () => {
    expect(bookedListQuery(booked([2026]), 2026)).toBe("?book=b1");
    expect(
      bookedListQuery(
        booked([2026], {
          mapping: {
            ...result().mapping,
            columns: { ...result().mapping.columns, book: 5 },
          },
        }),
        2026,
      ),
    ).toBe("?book=all");
  });

  it("opens the list on the latest year booked when that is not the current one", () => {
    expect(bookedListQuery(booked([2019, 2020, 2024]), 2026)).toBe(
      "?book=b1&year=2024",
    );
    expect(bookedListQuery(booked([2024, 2026]), 2026)).toBe("?book=b1");
    expect(bookedListQuery(booked([2026, 2027]), 2026)).toBe(
      "?book=b1&year=2027",
    );
    // Nothing booked: the list as it opens anyway.
    expect(bookedListQuery(booked([]), 2026)).toBe("?book=b1");
  });
});
