import { z } from "zod";
import {
  COST_IMPORT_ERROR_CODES,
  COST_IMPORT_FIELDS,
  type CostBookSplitMode,
  type CostCategory,
  type CostImportDateOrder,
  type CostImportErrorCode,
  type CostImportField,
  type CostImportPersonMode,
  type CostImportPersonRole,
  type CostImportRowAction,
  type CostImportShareUnit,
} from "#lib/api/enums.ts";
import { isApiError } from "#lib/api/errors.ts";
import {
  COST_IMPORT_MAX_FILE_BYTES,
  type CostImportResult,
  type costImportOptionsSchema,
} from "#lib/api/schemas/cost-import.ts";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { apiErrorMessage } from "#lib/error-message.ts";
import { m } from "#lib/paraglide/messages.js";
import { defaultBook, openBooks, parseBookParam } from "./books";
import { importErrorMessages } from "./import-labels";

/** The options as the request takes them (JSON text in the `options` part). */
export type ImportOptionsInput = z.input<typeof costImportOptionsSchema>;

/** A field a column can hold (`persons` is not one: per-person columns are mapped through `mapping.persons`). */
export type ColumnField = Exclude<CostImportField, "persons">;

export const COLUMN_FIELDS: readonly ColumnField[] = COST_IMPORT_FIELDS.filter(
  (field): field is ColumnField => field !== "persons",
);

export type PersonColumn = {
  column: number;
  role: CostImportPersonRole;
  userId: string | null;
};

export type PersonsMapping = {
  mode: CostImportPersonMode;
  shareUnit: CostImportShareUnit;
  columns: PersonColumn[];
};

/** The mapping on screen: the answer's, with what the person changed since laid over it. */
export type ImportMapping = {
  columns: Record<ColumnField, number | null>;
  persons: PersonsMapping;
};

export type TextCount = { text: string; count: number };

/** The book rows without a book of their own go to: the open book the address names, else the default book. */
export function importBook(
  books: readonly CostBook[],
  param: string | null,
): CostBook | undefined {
  const wanted = parseBookParam(param);
  return (
    openBooks(books).find((book) => book.id === wanted) ?? defaultBook(books)
  );
}

/**
 * How the page paces its requests: changes within 400 ms go out as one, and at most 15 a minute, below the server's 20
 * imports per person and minute, so a booking and a retry still fit.
 */
export const IMPORT_PACING = {
  quietMs: 400,
  budget: { max: 15, windowMs: 60_000 },
} as const;

/** How many rows one request reads for the preview (the server takes up to 500); the list renders them in chunks. */
export const IMPORT_PAGE_SIZE = 200;

/**
 * What the person chose, as the page keeps it. Everything left out is the server's proposal: `columns` holds only the
 * fields the person assigned (a column or null), `persons` replaces the proposed per-person columns as a whole once the
 * person touched them. A change of the sheet or the header row starts the mapping again, since the proposal depends on it.
 */
export type ImportForm = {
  /** The sheet to read; undefined while the server picks. */
  sheet?: string | undefined;
  /** The header row as the sheet numbers it (0 = none); undefined while the server finds it. */
  headerRow?: number | undefined;
  columns: Partial<Record<ColumnField, number | null>>;
  persons?: PersonsMapping | undefined;
  dateOrder?: CostImportDateOrder | undefined;
  decimalSeparator?: "." | "," | undefined;
  defaults: {
    bookId?: string | undefined;
    /** null: nobody (rows without a payer stay without one); undefined: the server's default, which is nobody too. */
    paidByUserId?: string | null | undefined;
    category?: CostCategory | undefined;
    /** As typed; only a three letter code goes out. */
    currency: string;
    splitMode?: CostBookSplitMode | undefined;
  };
  /** Texts of the sheet that matched nothing, and what the person mapped them to. */
  categoryMap: Record<string, CostCategory>;
  bookMap: Record<string, string>;
  personMap: Record<string, string>;
  payments: "settlement" | "skip";
  includeDuplicates: boolean;
  /** Decisions for single rows, by row number. */
  rowOverrides: Record<number, CostImportRowAction>;
  offset: number;
};

export function newImportForm(bookId?: string): ImportForm {
  return {
    columns: {},
    defaults: { bookId: bookId || undefined, currency: "" },
    categoryMap: {},
    bookMap: {},
    personMap: {},
    payments: "settlement",
    includeDuplicates: false,
    rowOverrides: {},
    offset: 0,
  };
}

/** The form for another sheet: everything the proposal of a sheet decides starts again. */
export function withSheet(form: ImportForm, sheet: string): ImportForm {
  return {
    ...newImportForm(form.defaults.bookId),
    defaults: form.defaults,
    payments: form.payments,
    includeDuplicates: form.includeDuplicates,
    sheet,
  };
}

/** The form for another header row of the same sheet: the columns are proposed again; the texts mapped stay. */
export function withHeaderRow(form: ImportForm, headerRow: number): ImportForm {
  return {
    ...form,
    headerRow,
    columns: {},
    persons: undefined,
    dateOrder: undefined,
    decimalSeparator: undefined,
    rowOverrides: {},
    offset: 0,
  };
}

/** A text a map can name: the request takes 1 to 200 characters. */
export function mappableText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 200;
}

const isCurrency = (text: string) => /^[A-Z]{3}$/.test(text);

function entriesOf<T>(map: Record<string, T>): [string, T][] {
  return Object.entries(map).filter(([text]) => mappableText(text));
}

/** The request's options for the form: only what the person decided, the server proposes the rest. */
export function importOptions(
  form: ImportForm,
  extra: { dryRun?: boolean; skipInvalid?: boolean; limit?: number } = {},
): ImportOptionsInput {
  const mapping: NonNullable<ImportOptionsInput["mapping"]> = {};
  if (Object.keys(form.columns).length > 0)
    mapping.columns = { ...form.columns };
  if (form.persons) {
    mapping.persons = {
      mode: form.persons.mode,
      shareUnit: form.persons.shareUnit,
      columns: form.persons.columns.map((c) => ({ ...c })),
    };
  }
  if (form.dateOrder) mapping.dateOrder = form.dateOrder;
  if (form.decimalSeparator) mapping.decimalSeparator = form.decimalSeparator;

  const d = form.defaults;
  const defaults: NonNullable<ImportOptionsInput["defaults"]> = {
    ...(d.bookId ? { bookId: d.bookId } : {}),
    ...(d.paidByUserId !== undefined ? { paidByUserId: d.paidByUserId } : {}),
    ...(d.category ? { category: d.category } : {}),
    ...(isCurrency(d.currency) ? { currency: d.currency } : {}),
    ...(d.splitMode ? { splitMode: d.splitMode } : {}),
  };
  const categoryMap = entriesOf(form.categoryMap).map(([text, category]) => ({
    text,
    category,
  }));
  const bookMap = entriesOf(form.bookMap).map(([text, bookId]) => ({
    text,
    bookId,
  }));
  const personMap = entriesOf(form.personMap).map(([text, userId]) => ({
    text,
    userId,
  }));
  const rowOverrides = Object.entries(form.rowOverrides)
    .map(([row, action]) => ({ row: Number(row), action }))
    .sort((a, b) => a.row - b.row);

  return {
    dryRun: extra.dryRun ?? true,
    ...(form.sheet !== undefined ? { sheet: form.sheet } : {}),
    ...(form.headerRow !== undefined ? { headerRow: form.headerRow } : {}),
    ...(Object.keys(mapping).length > 0 ? { mapping } : {}),
    ...(Object.keys(defaults).length > 0 ? { defaults } : {}),
    ...(categoryMap.length > 0 ? { categoryMap } : {}),
    ...(bookMap.length > 0 ? { bookMap } : {}),
    ...(personMap.length > 0 ? { personMap } : {}),
    payments: form.payments,
    includeDuplicates: form.includeDuplicates,
    ...(extra.skipInvalid ? { skipInvalid: true } : {}),
    ...(rowOverrides.length > 0 ? { rowOverrides } : {}),
    preview: {
      offset: form.offset,
      limit: extra.limit ?? IMPORT_PAGE_SIZE,
    },
  };
}

/** Whether the answer was read for the sheet and header row the form asks for, so its columns are the ones on screen. */
export function answerFits(
  result: CostImportResult,
  form: ImportForm,
): boolean {
  return (
    (form.sheet === undefined || form.sheet === result.sheet) &&
    (form.headerRow === undefined || form.headerRow === result.headerRow)
  );
}

/** The mapping on screen: the echoed one with the person's changes laid over it (they are in the next echo anyway). */
export function effectiveMapping(
  result: CostImportResult,
  form: ImportForm,
): ImportMapping {
  const columns = { ...result.mapping.columns } as Record<
    ColumnField,
    number | null
  >;
  for (const field of COLUMN_FIELDS) {
    const chosen = form.columns[field];
    if (chosen !== undefined) columns[field] = chosen;
  }
  const persons = form.persons ?? {
    mode: result.mapping.persons.mode,
    shareUnit: result.mapping.persons.shareUnit,
    columns: result.mapping.persons.columns.map((c) => ({ ...c })),
  };
  return { columns, persons };
}

/** What a column is: nothing, a field, or a person's column. */
export type ColumnChoice = "ignore" | "person" | ColumnField;

export function columnChoice(
  mapping: ImportMapping,
  column: number,
): ColumnChoice {
  if (mapping.persons.columns.some((c) => c.column === column)) return "person";
  return (
    COLUMN_FIELDS.find((field) => mapping.columns[field] === column) ?? "ignore"
  );
}

/** The roles a person's column may have in a mode. */
export function rolesFor(mode: CostImportPersonMode): CostImportPersonRole[] {
  switch (mode) {
    case "none":
      return [];
    case "share":
      return ["share"];
    case "paid_and_share":
      return ["paid", "share"];
    case "net":
      return ["net"];
  }
}

const normalized = (text: string) =>
  text.normalize("NFC").toLocaleLowerCase("de").replace(/\s+/g, " ").trim();

/** The member a column header names (`Anna bezahlt`, `Anteil Ben`): the one whose name stands in it; null for nobody. */
export function memberOfHeader(
  header: string,
  members: readonly { id: string; displayName: string }[],
): string | null {
  const text = normalized(header);
  if (!text) return null;
  const hits = members.filter((member) => {
    const name = normalized(member.displayName);
    return name !== "" && text.includes(name);
  });
  return hits.length === 1 ? (hits[0] as { id: string }).id : null;
}

/** The role a new person's column likely has: `paid` for a header that says so in a mode with paid columns. */
export function roleOfHeader(
  header: string,
  mode: CostImportPersonMode,
): CostImportPersonRole {
  const roles = rolesFor(mode);
  // "Bezahlt für X" / "Paid for X" (Tricount) is what X bears; only then "bezahlt" / "paid" says what X paid.
  if (
    roles.includes("paid") &&
    !/\b(?:für|for)\b/i.test(header) &&
    /bezahlt|paid|gezahlt/i.test(header)
  ) {
    return "paid";
  }
  return roles.includes("share") ? "share" : "net";
}

function withPersons(form: ImportForm, persons: PersonsMapping): ImportForm {
  const columns = [...persons.columns].sort((a, b) => a.column - b.column);
  // No column of a person left: there are none, and the mode says so (else the server refuses the mapping).
  return {
    ...form,
    persons:
      columns.length === 0
        ? { ...persons, mode: "none", columns }
        : { ...persons, columns },
  };
}

/**
 * The form after the person said what a column is. A field holds one column, so the field leaves the column it was at;
 * whatever the column was before (another field, a person's column) it is no longer. A person's column of a sheet without
 * any starts the mode `share`; its member and role are guessed from the header.
 */
export function assignColumn(
  form: ImportForm,
  mapping: ImportMapping,
  column: number,
  choice: ColumnChoice,
  hints: {
    header: string;
    members: readonly { id: string; displayName: string }[];
  },
): ImportForm {
  const columns = { ...form.columns };
  for (const field of COLUMN_FIELDS) {
    if (mapping.columns[field] === column && field !== choice) {
      columns[field] = null;
    }
  }
  let next: ImportForm = { ...form, columns };
  const wasPerson = mapping.persons.columns.some((c) => c.column === column);
  if (choice === "person") {
    if (wasPerson) return next;
    const mode =
      mapping.persons.mode === "none" ? "share" : mapping.persons.mode;
    next = withPersons(next, {
      ...mapping.persons,
      mode,
      columns: [
        ...mapping.persons.columns,
        {
          column,
          role: roleOfHeader(hints.header, mode),
          userId: memberOfHeader(hints.header, hints.members),
        },
      ],
    });
    return next;
  }
  if (choice !== "ignore") columns[choice] = column;
  if (wasPerson) {
    next = withPersons(next, {
      ...mapping.persons,
      columns: mapping.persons.columns.filter((c) => c.column !== column),
    });
  }
  return next;
}

/** The form after the role or the member of a person's column changed. */
export function setPersonColumn(
  form: ImportForm,
  mapping: ImportMapping,
  column: number,
  patch: Partial<Pick<PersonColumn, "role" | "userId">>,
): ImportForm {
  return withPersons(form, {
    ...mapping.persons,
    columns: mapping.persons.columns.map((c) =>
      c.column === column ? { ...c, ...patch } : c,
    ),
  });
}

/**
 * The form after the person picked how per-person columns are read. Columns keep a role the new mode allows; a share or
 * net column becomes the other where only that one is allowed, a paid column has no place outside `paid_and_share` and is
 * left out, and `none` leaves out every column.
 */
export function withPersonMode(
  form: ImportForm,
  mapping: ImportMapping,
  mode: CostImportPersonMode,
): ImportForm {
  const roles = rolesFor(mode);
  const columns = mapping.persons.columns.flatMap((c): PersonColumn[] => {
    if (roles.includes(c.role)) return [c];
    if (c.role === "paid" || roles.length === 0) return [];
    return [{ ...c, role: roles.includes("share") ? "share" : "net" }];
  });
  return { ...form, persons: { ...mapping.persons, mode, columns } };
}

export function withShareUnit(
  form: ImportForm,
  mapping: ImportMapping,
  shareUnit: CostImportShareUnit,
): ImportForm {
  return { ...form, persons: { ...mapping.persons, shareUnit } };
}

/** What stops the per-person columns from being sent (the server's own rules, checked first); undefined when nothing. */
export function personsProblem(persons: PersonsMapping): string | undefined {
  if (persons.mode !== "none" && persons.columns.length === 0) {
    return m.costs_import_persons_need_columns();
  }
  const roles = rolesFor(persons.mode);
  if (persons.columns.some((c) => !roles.includes(c.role))) {
    return m.costs_import_persons_role_mismatch();
  }
  return undefined;
}

/** The form after the person decided a row: an action, or "auto" for what the server decides. */
export function withRowAction(
  form: ImportForm,
  row: number,
  action: CostImportRowAction | "auto",
): ImportForm {
  const rowOverrides = { ...form.rowOverrides };
  if (action === "auto") delete rowOverrides[row];
  else rowOverrides[row] = action;
  return { ...form, rowOverrides };
}

/** A map with `text` set to `value`, or without it for "". */
export function withMapped<T extends string>(
  map: Record<string, T>,
  text: string,
  value: T | "",
): Record<string, T> {
  const next = { ...map };
  if (value === "") delete next[text];
  else next[text] = value;
  return next;
}

/** A text of the sheet to resolve: open (`unmatched`), or resolved by a map of the request (`mapped`). */
export type TextToResolve = TextCount & { resolved: boolean };

function textsOf(
  open: readonly TextCount[],
  mapped: readonly TextCount[],
): TextToResolve[] {
  const listed = new Set(open.map((t) => t.text));
  return [
    ...open.map(({ text, count }) => ({ text, count, resolved: false })),
    ...mapped
      .filter((t) => !listed.has(t.text))
      .map(({ text, count }) => ({ text, count, resolved: true })),
  ];
}

/**
 * The texts the person can map, from the answer alone: the open ones first, then those the request's maps resolved (which
 * the answer no longer lists as unmatched). What each stands for is the form's map, which is what goes out.
 */
export function textsToResolve(result: CostImportResult): {
  categories: TextToResolve[];
  books: TextToResolve[];
  people: TextToResolve[];
} {
  return {
    categories: textsOf(result.unmatched.categories, result.mapped.categories),
    books: textsOf(result.unmatched.books, result.mapped.books),
    people: textsOf(result.unmatched.people, result.mapped.people),
  };
}

/** What the page asks for besides the columns. */
export type ImportQuestions = {
  sheet: boolean;
  dateOrder: boolean;
  decimalSeparator: boolean;
};

export function importQuestions(
  result: CostImportResult,
  form: ImportForm,
): ImportQuestions {
  return {
    sheet: result.sheets.length > 1,
    dateOrder:
      form.dateOrder !== undefined ||
      result.mapping.dateOrder !== null ||
      result.dates.needsOrder,
    decimalSeparator:
      form.decimalSeparator !== undefined ||
      result.mapping.decimalSeparator !== null ||
      result.amounts.needsSeparator,
  };
}

/** Why a file is not sent at all (empty, larger than the server reads); undefined when it may go. */
export function fileProblem(file: Pick<File, "size">): string | undefined {
  if (file.size === 0) return importErrorMessages.empty({});
  if (file.size > COST_IMPORT_MAX_FILE_BYTES) {
    return importErrorMessages.too_large({ limit: "file" });
  }
  return undefined;
}

const headerRowsSchema = z.array(
  z.object({ row: z.number().int(), cells: z.array(z.string()) }),
);
const sheetsSchema = z.array(
  z.object({ name: z.string(), hidden: z.boolean(), rows: z.number().int() }),
);

/** A refusal of the import, worded, with what the page can offer next. */
export type ImportFailure = {
  code:
    | CostImportErrorCode
    | "upload_refused"
    | "rate_limited"
    | "network"
    | "other";
  message: string;
  /** Sending the same request again may work (busy, too many requests, no connection). */
  retry: boolean;
  /** Seconds to wait before trying again (429). */
  retryAfterSeconds?: number | undefined;
  /** The file cannot be read as it is: another file is the way on. */
  fileProblem: boolean;
  /** `no_header_row`: the first rows of the sheet, to pick the header from. */
  rows?: { row: number; cells: string[] }[] | undefined;
  /** The sheets of the workbook and the one read, where the refusal names them (`no_header_row`), so another can be picked. */
  sheets?: CostImportResult["sheets"] | undefined;
  sheet?: string | undefined;
};

const FILE_CODES: ReadonlySet<CostImportErrorCode> = new Set([
  "empty",
  "too_large",
  "unsupported_type",
  "encrypted",
  "unreadable",
  "timeout",
]);

function detailsOf(err: unknown): Record<string, unknown> {
  if (!isApiError(err)) return {};
  const details = err.details;
  return details !== null && typeof details === "object"
    ? (details as Record<string, unknown>)
    : {};
}

/** The import's own code of a refusal (`details.code`), if it has one. */
export function importErrorCode(err: unknown): CostImportErrorCode | undefined {
  const code = detailsOf(err).code;
  return (COST_IMPORT_ERROR_CODES as readonly unknown[]).includes(code)
    ? (code as CostImportErrorCode)
    : undefined;
}

/** The wait a 429 asks for, from `details.retryAfterSeconds` (what the `Retry-After` header carries). */
export function retryAfterSeconds(err: unknown): number | undefined {
  const value = detailsOf(err).retryAfterSeconds;
  return typeof value === "number" && value > 0 ? Math.ceil(value) : undefined;
}

/**
 * A refusal worded, with what helps next. `booking`: the request booked, so a lost answer leaves it unclear whether it did
 * (booking again books nothing twice: the rows' keys are already there).
 */
export function importFailure(
  err: unknown,
  opts: { booking?: boolean } = {},
): ImportFailure {
  if (!isApiError(err)) {
    return {
      code: "network",
      message: opts.booking
        ? m.costs_import_error_booking_lost()
        : m.costs_import_error_network(),
      retry: true,
      fileProblem: false,
    };
  }
  const code = importErrorCode(err);
  const details = detailsOf(err);
  if (code) {
    const header = code === "no_header_row";
    const rows = header ? headerRowsSchema.safeParse(details.rows) : undefined;
    // `no_header_row` names the workbook's sheets; any other refusal that does (a sheet over a cap) is read the same way.
    const sheets = sheetsSchema.safeParse(details.sheets);
    return {
      code,
      message: importErrorMessages[code](details),
      retry: code === "busy",
      // Too many entries to book is the mapping's doing (several payers per row), not the file's.
      fileProblem:
        FILE_CODES.has(code) &&
        !(code === "too_large" && details.limit === "costs"),
      rows: rows?.success ? rows.data : undefined,
      sheets: sheets.success ? sheets.data : undefined,
      sheet: typeof details.sheet === "string" ? details.sheet : undefined,
    };
  }
  if (err.status === 413) {
    // The client never sends a file over the cap: a 413 without the import's code is a body limit in front of it
    // (`BODY_SIZE_LIMIT` or a proxy) that whoever runs hauswart has to raise.
    return {
      code: "upload_refused",
      message: m.costs_import_error_upload_refused(),
      retry: false,
      fileProblem: true,
    };
  }
  if (err.code === "rate_limited") {
    const seconds = retryAfterSeconds(err);
    return {
      code: "rate_limited",
      message:
        seconds === undefined
          ? m.costs_import_error_rate_limited_plain()
          : m.costs_import_error_rate_limited({ seconds }),
      retry: true,
      retryAfterSeconds: seconds,
      fileProblem: false,
    };
  }
  return {
    code: "other",
    message: apiErrorMessage(err),
    retry: err.status >= 500,
    fileProblem: false,
  };
}

/**
 * Why the skipped rows book nothing, adding up to `counts.skipped`: already imported, with errors, existing already (left
 * out unless `includeDuplicates`), and the rest (left out by the person, payments left out). The answer counts the duplicate
 * flag, not the reason, so a payment left out that is also a duplicate would be counted twice: the duplicates are capped by
 * what is left.
 */
export function skippedBreakdown(
  counts: CostImportResult["counts"],
  includeDuplicates: boolean,
): { already: number; invalid: number; duplicates: number; other: number } {
  const already = counts.alreadyImported;
  const invalid = counts.invalid;
  const left = Math.max(0, counts.skipped - already - invalid);
  const duplicates = includeDuplicates ? 0 : Math.min(counts.duplicates, left);
  return { already, invalid, duplicates, other: left - duplicates };
}

/** Whether booking would write anything. */
export function hasSomethingToBook(result: CostImportResult): boolean {
  return result.counts.entries + result.counts.payments > 0;
}

/** Whether there is nothing new because this person booked the rows of this very file before (the same file again). */
export function allAlreadyImported(result: CostImportResult): boolean {
  return result.counts.alreadyImported > 0 && !hasSomethingToBook(result);
}

/** The costs list to look at after booking: the book the rows went to, or every book when the file names books. */
export function bookedListQuery(result: CostImportResult): { book: string } {
  return {
    book: result.mapping.columns.book !== null ? "all" : result.defaults.bookId,
  };
}
