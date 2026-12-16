import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type {
  CostCategory,
  CostImportDateOrder,
  CostImportRowAction,
  CostImportSkipReason,
} from "#lib/api/enums.ts";
import {
  COST_IMPORT_HEADER_SCAN_ROWS,
  COST_IMPORT_MAX_ENTRIES,
  COST_IMPORT_MAX_SHARES,
  COST_IMPORT_MAX_ISSUES,
  COST_IMPORT_MAX_ROWS,
  COST_IMPORT_MAX_UNMATCHED,
  COST_IMPORT_SAMPLES,
  type CostImportOptions,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { MAX_COST_TAGS } from "#lib/api/schemas/cost-tags.ts";
import type { CreateCostRequest } from "#lib/api/schemas/costs.ts";
import type { CreateSettlementRequest } from "#lib/api/schemas/settlements.ts";
import { nameKey } from "#lib/costs/names.ts";
import type { PaymentCaller } from "#lib/costs/settlement-rights.ts";
import { compareIds } from "#lib/money.ts";
import {
  assets,
  costBooks,
  costEntries,
  costTags,
  defects,
  rooms,
  settlements,
  users,
  type DB,
} from "#lib/server/db.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { defaultCostBook } from "../books";
import { groupBookIds } from "../people";
import { findCostsByKeys, sameCostRequest, type CostRecord } from "../costs";
import { mayRecordRequest } from "../settlements";
import { insertCostsInBulk, insertSettlementsInBulk } from "./bulk";
import { createCostTag } from "../tags";
import {
  columnDateOrder,
  columnDecimalSeparator,
  dateOfCell,
  hasValue,
  readAmountText,
  textOfCell,
} from "./cells";
import { CostImportError } from "./errors";
import type { Cell, GridRow, ParsedFile } from "./grid";
import {
  COLUMN_FIELDS,
  columnLetter,
  findHeaderRow,
  headersOf,
  isRoleLabelRow,
  normalizeHeader,
  proposeMapping,
  type ColumnMap,
  type Member,
  type PersonsMapping,
} from "./headers";
import { interpretRow, type BookInfo, type Issue, type RowPlan } from "./rows";
import { parseIsolated } from "./runner";

type Ctx = ServiceContext;

/** The reasons a data row books nothing (`counts.skippedBy`); empty rows and total lines are counted apart. */
const DATA_SKIP_REASONS = [
  "override",
  "invalid",
  "already_imported",
  "payments_skipped",
  "duplicate",
] as const satisfies readonly CostImportSkipReason[];

export interface CostImportInput {
  bytes: Uint8Array;
  options: CostImportOptions;
  /** Today in the household time zone. */
  today: string;
}

const invalidMapping = (field: string, message: string) =>
  new CostImportError("mapping_invalid", { field }, message);

/** The idempotency key of a part of a row: the file, the sheet and the row decide it, the mapping does not. */
export function importKey(
  fileSha: string,
  sheet: string,
  row: number,
  part: string,
): string {
  const digest = createHash("sha256")
    .update(`${fileSha}\n${sheet}\n${row}\n${part}`)
    .digest("base64url");
  return `imp1.${digest.slice(0, 43)}`;
}

/** Rows at the end of a sheet that are totals: a total or balance word, or numbers without a date or a title. */
const FOOTER_WORDS = new Set([
  "total",
  "totals",
  "total balance",
  "summe",
  "gesamt",
  "gesamtsumme",
  "gesamtsaldo",
  "saldo",
  "balance",
  "sum",
]);

/**
 * The total word a row is titled with: in the title cell, or in its first text cell where no column is the title (a payee
 * called "Total" is no total line); null when there is none.
 */
function totalWordOf(
  cells: readonly Cell[],
  columns: ColumnMap,
): string | null {
  const cell =
    columns.title !== null
      ? (cells[columns.title] ?? null)
      : (cells.find((c) => typeof c === "string") ?? null);
  return typeof cell === "string" && FOOTER_WORDS.has(normalizeHeader(cell))
    ? cell.trim()
    : null;
}

/**
 * A total line: titled with a total or balance word and without a date or without an amount (a real last row titled
 * "Total" with a date and an amount stays a row, with the warning `looks_like_total`; Splitwise's "Total balance" line has
 * a date but no cost), or numbers without a date, a title or a payee.
 */
function isFooterLike(
  cells: readonly Cell[],
  columns: ColumnMap,
  dates: { date1904: boolean; today: string },
): boolean {
  const at = (i: number | null) => (i === null ? null : (cells[i] ?? null));
  if (totalWordOf(cells, columns) !== null) {
    const date = dateOfCell(at(columns.date), { ...dates, order: null });
    // Ambiguous or implausible: still a date someone wrote.
    const dated = date !== null && (date.ok || date.code !== "invalid_date");
    return !dated || !hasValue(at(columns.amount));
  }
  return (
    !hasValue(at(columns.date)) &&
    !hasValue(at(columns.title)) &&
    !hasValue(at(columns.payee)) &&
    cells.some((c) => typeof c === "number")
  );
}

function sampleText(cell: Cell, date1904: boolean): string | null {
  if (cell !== null && typeof cell === "object" && "error" in cell) {
    return "#ERROR";
  }
  const text = textOfCell(cell, date1904);
  return text === null ? null : text.slice(0, 60);
}

/** Whether a text reads as an amount, without any pattern running over long text. */
function looksLikeAmount(text: string): boolean {
  return readAmountText(text, ".").ok || readAmountText(text, ",").ok;
}

function columnKind(
  cells: readonly Cell[],
  date1904: boolean,
  today: string,
): CostImportResult["columns"][number]["kind"] {
  let dates = 0;
  let numbers = 0;
  let texts = 0;
  for (const cell of cells) {
    if (cell === null) continue;
    if (typeof cell === "object" && "serial" in cell) {
      dates++;
    } else if (
      typeof cell === "number" ||
      (typeof cell === "object" && "percent" in cell)
    ) {
      numbers++;
    } else if (
      typeof cell === "string" &&
      dateOfCell(cell, { date1904, order: "dmy", today })?.ok
    ) {
      dates++;
    } else if (typeof cell === "string" && looksLikeAmount(cell)) {
      numbers++;
    } else texts++;
  }
  const total = dates + numbers + texts;
  if (total === 0) return "empty";
  if (dates >= total * 0.8) return "date";
  if (numbers >= total * 0.8) return "number";
  if (texts >= total * 0.8) return "text";
  return "mixed";
}

function countList(map: Map<string, { text: string; count: number }>) {
  return [...map.values()]
    .sort((a, b) => b.count - a.count || compareIds(a.text, b.text))
    .slice(0, COST_IMPORT_MAX_UNMATCHED);
}

function tally(
  map: Map<string, { text: string; count: number }>,
  text: string,
) {
  const key = normalizeHeader(text);
  const hit = map.get(key);
  if (hit) hit.count++;
  else map.set(key, { text, count: 1 });
}

/** The first rows of a sheet as text, for a client that asks the person to name the header row. */
function firstRows(rows: readonly GridRow[], date1904: boolean) {
  return rows
    .filter((r) => r.r < COST_IMPORT_HEADER_SCAN_ROWS)
    .map((r) => ({
      row: r.r + 1,
      cells: r.cells.map((c) => (sampleText(c, date1904) ?? "").slice(0, 50)),
    }));
}

interface Household {
  currency: string;
  people: { id: string; ownershipBps: number }[];
  members: Member[];
  memberIds: Set<string>;
  books: BookInfo[];
}

function loadHousehold(ctx: Ctx): Household {
  const rows = ctx.db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      ownershipBps: users.ownershipBps,
    })
    .from(users)
    .all()
    .sort((a, b) => compareIds(a.id, b.id));
  // A group book (people outside the household) takes no import: it is not offered, as if it were not there.
  const groups = groupBookIds(ctx);
  const books = ctx.db
    .select()
    .from(costBooks)
    .all()
    .filter((b) => !groups.has(b.id))
    .map((b): BookInfo => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      archived: b.archivedAt !== null,
      taxRelevant: b.taxRelevant,
      defaultSplitMode: b.defaultSplitMode,
    }));
  return {
    currency: getHousehold(ctx).currency,
    people: rows.map((u) => ({ id: u.id, ownershipBps: u.ownershipBps })),
    members: rows.map((u) => ({
      id: u.id,
      names: [u.displayName, u.username].filter((n): n is string => !!n),
    })),
    memberIds: new Set(rows.map((u) => u.id)),
    books,
  };
}

/** A lookup of things by name: one hit, or nothing for a name that is missing or not unique. */
function byName(rows: readonly { id: string; name: string }[]) {
  const map = new Map<string, string | null>();
  for (const r of rows) {
    const key = nameKey(r.name);
    map.set(key, map.has(key) ? null : r.id);
  }
  return (text: string) => map.get(nameKey(text)) ?? undefined;
}

function resolvePersons(
  requested: CostImportOptions["mapping"],
  proposal: PersonsMapping,
  columns: ColumnMap,
  household: Household,
): PersonsMapping {
  const persons = requested?.persons ?? proposal;
  const allowed: Record<PersonsMapping["mode"], readonly string[]> = {
    none: [],
    share: ["share"],
    paid_and_share: ["paid", "share"],
    net: ["net"],
  };
  const used = new Set(
    Object.values(columns).filter((c): c is number => c !== null),
  );
  const seen = new Set<number>();
  for (const column of persons.columns) {
    if (!allowed[persons.mode].includes(column.role)) {
      throw invalidMapping(
        "mapping.persons.columns",
        `A ${column.role} column does not belong to the mode ${persons.mode}`,
      );
    }
    if (seen.has(column.column)) {
      throw invalidMapping(
        "mapping.persons.columns",
        "A column is listed twice",
      );
    }
    seen.add(column.column);
    if (used.has(column.column)) {
      throw invalidMapping(
        "mapping.persons.columns",
        "A person's column is also mapped to a field",
      );
    }
    if (column.userId !== null && !household.memberIds.has(column.userId)) {
      throw invalidMapping(
        "mapping.persons.columns",
        "A person's column names somebody who is not a member",
      );
    }
  }
  if (persons.mode !== "none" && persons.columns.length === 0) {
    throw invalidMapping(
      "mapping.persons.columns",
      "The mode needs per-person columns",
    );
  }
  return {
    mode: persons.mode,
    shareUnit: persons.shareUnit,
    columns: [...persons.columns],
  };
}

interface Decision {
  plan: RowPlan;
  /** The entries booking inserts (the row's, less those booked from this file before). */
  insert: RowPlan["entries"];
  action: CostImportRowAction;
  skipReason: CostImportSkipReason | null;
  duplicate: boolean;
  alreadyImported: boolean;
}

type Earlier =
  /** Booked before: the row is skipped; `warning` when what was booked differs from what this run would book. */
  | { kind: "imported"; warning: Issue | null }
  /** Some entries of the row exist as this run books them, the others were deleted since: `insert` completes it. */
  | { kind: "complete"; insert: RowPlan["entries"] }
  /** Some entries exist, others do not, and the row cannot be completed as it was booked. */
  | { kind: "partial" };

const importedDifferently = (message: string): Issue => ({
  field: null,
  code: "imported_differently",
  message,
  value: null,
});

/**
 * What the caller booked from this row of this file before, under any of its keys (`stored`: the entries `e0`, `e1`, ... by
 * part; `payment`: `p`), against what this run would book. Null when nothing was. Nothing is ever booked twice: a row with
 * any record under its keys books nothing, except the parts of a row of several payers that were deleted since while
 * every part still there is as this run books it and nothing else is there.
 */
function earlierOf(
  ctx: Ctx,
  plan: RowPlan,
  stored: readonly (CostRecord | undefined)[],
  payment: typeof settlements.$inferSelect | undefined,
): Earlier | null {
  const anyEntry = stored.some((e) => e !== undefined);
  if (!anyEntry && payment === undefined) return null;
  if (plan.payment) {
    if (payment === undefined) {
      return {
        kind: "imported",
        warning: importedDifferently(
          "This row of this file was booked as a cost entry before; it is not recorded again as a payment",
        ),
      };
    }
    const r = plan.payment.request;
    const same =
      payment.fromUserId === r.fromUserId &&
      payment.toUserId === r.toUserId &&
      payment.amountMinor === r.amountMinor &&
      payment.currency === r.currency &&
      payment.bookId === (r.bookId ?? null);
    return {
      kind: "imported",
      warning:
        same && !anyEntry
          ? null
          : importedDifferently(
              "This row of this file was recorded before with other values; it is not recorded again",
            ),
    };
  }
  const planned = plan.entries;
  if (planned.length === 0) {
    // The row cannot be read this time (its errors say why), but something of it was booked: it stays as it is.
    return { kind: "imported", warning: null };
  }
  const within = stored.slice(0, planned.length);
  const outside =
    payment !== undefined ||
    stored.slice(planned.length).some((e) => e !== undefined);
  const present = within.filter((e) => e !== undefined).length;
  const allSame = within.every(
    (e, i) => e === undefined || sameCostRequest(ctx, e, planned[i]!.request),
  );
  if (present === 0) {
    return {
      kind: "imported",
      warning: importedDifferently(
        payment !== undefined
          ? "This row of this file was recorded as a payment before; it is not booked again as a cost entry"
          : "This row of this file was booked before as other entries; it is not booked again",
      ),
    };
  }
  if (present === planned.length) {
    return {
      kind: "imported",
      warning:
        allSame && !outside
          ? null
          : importedDifferently(
              "This row of this file was booked before with other values; it is not booked again",
            ),
    };
  }
  if (allSame && !outside) {
    return {
      kind: "complete",
      insert: planned.filter((_, i) => within[i] === undefined),
    };
  }
  return { kind: "partial" };
}

const entryKey = (e: {
  bookId: string;
  date: string;
  amountMinor: number;
  currency: string;
  title: string;
}) =>
  `${e.bookId}|${e.date}|${e.amountMinor}|${e.currency}|${nameKey(e.title).replace(/\s+/g, " ")}`;

const paymentKey = (p: {
  bookId: string | null;
  date: string;
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
  currency: string;
}) =>
  `${p.bookId}|${p.date}|${p.fromUserId}|${p.toUserId}|${p.amountMinor}|${p.currency}`;

function chunks<T>(list: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * `POST /costs/import`: reads a spreadsheet (xlsx, xls or CSV) in a parser process of its own, proposes a mapping or applies the
 * request's, and answers what would be booked row by row. With `dryRun: false` it books every row that is to be booked in
 * one transaction (new tags first, then entries and payments through the bulk path of `bulk.ts`), all or nothing, and
 * refuses while rows have errors unless `skipInvalid`. Each entry and payment carries an idempotency key made of the
 * file's hash, the sheet and the row, and a row with a record under any of its keys books nothing again (`earlierOf`), so
 * the same file books nothing twice for the same person, however it is mapped. A payment is recorded by the person who
 * receives it or by an administrator, as `POST /settlements` has it (`mayRecordRequest`): the payments the `caller` may
 * not record are left out as `payments_skipped`, in the preview too.
 */
export async function importCosts(
  ctx: Ctx,
  input: CostImportInput,
  caller: PaymentCaller,
  opts: { timeoutMs?: number } = {},
): Promise<CostImportResult> {
  const { bytes, options, today } = input;
  const fileSha = createHash("sha256").update(bytes).digest("hex");
  const { file: parsed } = await parseIsolated(
    { bytes, sheet: options.sheet },
    { timeoutMs: opts.timeoutMs, owner: caller.id },
  );
  return buildImport(ctx, parsed, {
    fileSha,
    bytes: bytes.length,
    options,
    today,
    caller,
  });
}

/** Everything after the parse, on the main thread: mapping, rows, duplicates, counts, and the booking itself. */
export function buildImport(
  ctx: Ctx,
  parsed: ParsedFile,
  input: {
    fileSha: string;
    bytes: number;
    options: CostImportOptions;
    today: string;
    caller: PaymentCaller;
  },
): CostImportResult {
  const { options, today, caller, fileSha } = input;
  const userId = caller.id;
  const household = loadHousehold(ctx);
  const rows = parsed.rows;

  // Options that name things in the database. Each map is keyed by normalized text; the later of two entries with the
  // same key wins, and `mapTexts` keeps its text as the request gave it for the answer's `mapped`.
  const mapTexts = {
    people: new Map<string, string>(),
    books: new Map<string, string>(),
    categories: new Map<string, string>(),
  };
  const personMap = new Map<string, string | null>();
  for (const [i, entry] of (options.personMap ?? []).entries()) {
    if (entry.userId !== null && !household.memberIds.has(entry.userId)) {
      throw invalidMapping(
        `personMap.${i}.userId`,
        "Not a member of the household",
      );
    }
    personMap.set(normalizeHeader(entry.text), entry.userId);
    mapTexts.people.set(normalizeHeader(entry.text), entry.text);
  }
  // Books looked up by id, name and slug in maps built once: a member can create any number of books, and the CSV export
  // names a book in every row.
  const booksById = new Map(household.books.map((b) => [b.id, b]));
  const booksByName = new Map<string, BookInfo>();
  const booksBySlug = new Map<string, BookInfo>();
  for (const b of household.books) {
    if (!booksByName.has(nameKey(b.name))) booksByName.set(nameKey(b.name), b);
    if (!booksBySlug.has(b.slug)) booksBySlug.set(b.slug, b);
  }
  const bookMap = new Map<string, BookInfo>();
  for (const [i, entry] of (options.bookMap ?? []).entries()) {
    const book = booksById.get(entry.bookId);
    if (!book) throw invalidMapping(`bookMap.${i}.bookId`, "No such cost book");
    bookMap.set(normalizeHeader(entry.text), book);
    mapTexts.books.set(normalizeHeader(entry.text), entry.text);
  }
  const categoryMap = new Map<string, CostCategory>();
  for (const entry of options.categoryMap ?? []) {
    categoryMap.set(normalizeHeader(entry.text), entry.category);
    mapTexts.categories.set(normalizeHeader(entry.text), entry.text);
  }
  const defaults = options.defaults ?? {};
  let defaultBook: BookInfo;
  if (defaults.bookId !== undefined) {
    const hit = booksById.get(defaults.bookId);
    if (!hit) {
      throw invalidMapping(
        "defaults.bookId",
        groupBookIds(ctx).has(defaults.bookId)
          ? "A cost book with people outside the household takes no import"
          : "No such cost book",
      );
    }
    if (hit.archived) {
      throw invalidMapping("defaults.bookId", "The cost book is archived");
    }
    defaultBook = hit;
  } else {
    const fallback = booksById.get(defaultCostBook(ctx).id);
    if (!fallback) {
      throw invalidMapping(
        "defaults.bookId",
        "The default cost book is not available for the import: choose another book",
      );
    }
    defaultBook = fallback;
  }
  const defaultPayer = defaults.paidByUserId ?? null;
  if (defaultPayer !== null && !household.memberIds.has(defaultPayer)) {
    throw invalidMapping(
      "defaults.paidByUserId",
      "Not a member of the household",
    );
  }

  // The header row and where the data starts.
  let header: number;
  if (options.headerRow !== undefined) {
    header = options.headerRow - 1;
  } else {
    const width = Math.max(0, ...rows.slice(0, 40).map((r) => r.cells.length));
    const found = findHeaderRow(rows, width);
    if (found === null) {
      throw new CostImportError("no_header_row", {
        rows: firstRows(rows, parsed.date1904),
        sheets: parsed.sheets,
        sheet: parsed.sheet,
      });
    }
    header = found;
  }
  const rowAt = new Map(rows.map((r) => [r.r, r]));
  const subHeader = header >= 0 && isRoleLabelRow(rowAt.get(header + 1));
  const dataStart = header + (subHeader ? 2 : 1);
  const dataRows = rows.filter((r) => r.r >= dataStart);
  const width = Math.max(
    0,
    rowAt.get(header)?.cells.length ?? 0,
    ...dataRows.map((r) => r.cells.length),
  );
  const headers =
    header >= 0
      ? headersOf(rowAt.get(header), width)
      : Array.from({ length: width }, () => "");
  const proposal = proposeMapping({
    headers,
    above:
      header >= 1 && rowAt.has(header - 1)
        ? headersOf(rowAt.get(header - 1), width)
        : null,
    below: subHeader ? headersOf(rowAt.get(header + 1), width) : null,
    members: household.members,
    personMap,
  });

  // The mapping: the request's parts over the proposal.
  const requested = options.mapping?.columns ?? {};
  const columns = Object.fromEntries(
    COLUMN_FIELDS.map((f) => [
      f,
      requested[f] === undefined ? proposal.columns[f] : requested[f],
    ]),
  ) as ColumnMap;
  const persons = resolvePersons(
    options.mapping,
    proposal.persons,
    columns,
    household,
  );

  // Footer lines at the end.
  const footers = new Set<number>();
  for (let i = dataRows.length - 1; i >= 0; i--) {
    if (
      !isFooterLike(dataRows[i]!.cells, columns, {
        date1904: parsed.date1904,
        today,
      })
    ) {
      break;
    }
    footers.add(dataRows[i]!.r);
  }
  const bodyRows = dataRows.filter((r) => !footers.has(r.r));
  if (bodyRows.length > COST_IMPORT_MAX_ROWS) {
    throw new CostImportError("too_many_rows", {
      limit: COST_IMPORT_MAX_ROWS,
      rows: bodyRows.length,
      sheets: parsed.sheets,
      sheet: parsed.sheet,
    });
  }
  const lastRow =
    dataRows.length > 0 ? dataRows[dataRows.length - 1]!.r : dataStart - 1;
  const emptyRows = Math.max(0, lastRow - dataStart + 1 - dataRows.length);

  const cellsOf = (field: "date" | "amount") =>
    columns[field] === null
      ? []
      : bodyRows
          .map((r) => r.cells[columns[field] as number])
          .filter((c): c is string => typeof c === "string");
  const dateOrder: CostImportDateOrder | null =
    options.mapping?.dateOrder ?? columnDateOrder(cellsOf("date"));
  const decimalSeparator =
    options.mapping?.decimalSeparator ??
    columnDecimalSeparator([
      ...cellsOf("amount"),
      ...persons.columns.flatMap((p) =>
        bodyRows
          .map((r) => r.cells[p.column])
          .filter((c): c is string => typeof c === "string"),
      ),
    ]);

  // Lookups for the hauswart CSV's links, read only when a column asks for them.
  const assetOfText =
    columns.asset === null
      ? () => undefined
      : byName(
          ctx.db
            .select({ id: assets.id, name: assets.name })
            .from(assets)
            .all(),
        );
  const roomOfText =
    columns.room === null
      ? () => undefined
      : byName(
          ctx.db.select({ id: rooms.id, name: rooms.name }).from(rooms).all(),
        );
  const defectNumbers =
    columns.defect === null
      ? new Map<number, string>()
      : new Map(
          ctx.db
            .select({ id: defects.id, number: defects.number })
            .from(defects)
            .all()
            .map((d) => [d.number, d.id]),
        );
  const defectOfText = (text: string) => {
    const m = /^#?\s*(\d+)/.exec(text.trim());
    return m ? defectNumbers.get(Number(m[1])) : undefined;
  };
  const bookOfText = (text: string) => {
    const mapped = bookMap.get(normalizeHeader(text));
    if (mapped) return mapped;
    return (
      booksByName.get(nameKey(text)) ??
      booksBySlug.get(text.trim().toLowerCase())
    );
  };

  const overrides = new Map(
    (options.rowOverrides ?? []).map((o) => [o.row, o.action]),
  );
  const rowCtx = {
    today,
    date1904: parsed.date1904,
    columns,
    persons,
    dateOrder,
    decimalSeparator,
    defaults: {
      book: defaultBook,
      paidByUserId: defaultPayer,
      category: defaults.category ?? ("other" as const),
      currency: defaults.currency ?? household.currency,
      splitMode: defaults.splitMode ?? null,
    },
    people: household.people,
    members: household.members,
    personMap,
    categoryMap,
    bookMap,
    bookOfText,
    assetOfText,
    roomOfText,
    defectOfText,
    overrides,
    keyOf: (row: number, part: string) =>
      importKey(fileSha, parsed.sheet, row, part),
  };

  // Entries are counted as the rows are read: a file over the cap is refused before the rest is read. The cap shrinks with
  // the household, since every entry may book a share for each member and booking time grows with the shares.
  const maxEntries = Math.min(
    COST_IMPORT_MAX_ENTRIES,
    Math.floor(COST_IMPORT_MAX_SHARES / Math.max(1, household.people.length)),
  );
  const plans: ReturnType<typeof interpretRow>[] = [];
  let plannedEntries = 0;
  for (const r of bodyRows) {
    const plan = interpretRow(r.cells, r.r + 1, rowCtx);
    if (totalWordOf(r.cells, columns) !== null) {
      plan.warnings.push({
        field: "title",
        code: "looks_like_total",
        message:
          "The title is a total word but the row has a date and an amount, so it is read as a row; leave it out if it sums up the rows above",
        value: null,
      });
    }
    if (r.hidden) {
      plan.warnings.push({
        field: null,
        code: "hidden_row",
        message:
          "The row is hidden in the workbook (by hand or by a filter); it is read like any other",
        value: null,
      });
    }
    plannedEntries += plan.entries.length;
    if (plannedEntries > maxEntries) {
      throw new CostImportError(
        "too_large",
        { limit: "costs", max: maxEntries, entries: plannedEntries },
        "The import would book too many cost entries at once",
      );
    }
    plans.push(plan);
  }

  // What the caller booked from this file before, under every key a row can have whatever this run makes of it: its
  // entries (`e0`, `e1`, ... one per payer, so at most one per member) and its payment (`p`).
  const partsPerRow = Math.max(1, household.people.length);
  const rowKeys = new Map<number, { entries: string[]; payment: string }>();
  for (const plan of plans) {
    if (plan.override === "skip") continue;
    rowKeys.set(plan.row, {
      entries: Array.from({ length: partsPerRow }, (_, j) =>
        rowCtx.keyOf(plan.row, `e${j}`),
      ),
      payment: rowCtx.keyOf(plan.row, "p"),
    });
  }
  const imported = findCostsByKeys(
    ctx,
    userId,
    [...rowKeys.values()].flatMap((k) => k.entries),
  );
  const importedPayments = new Map<string, typeof settlements.$inferSelect>();
  for (const part of chunks([...rowKeys.values()].map((k) => k.payment))) {
    for (const row of ctx.db
      .select()
      .from(settlements)
      .where(
        and(
          eq(settlements.createdBy, userId),
          inArray(settlements.idempotencyKey, part),
        ),
      )
      .all()) {
      importedPayments.set(row.idempotencyKey as string, row);
    }
  }
  const dates = plans
    .flatMap((p) => [
      ...p.entries.map((e) => e.display.date),
      ...(p.payment ? [p.payment.display.date] : []),
    ])
    .sort();
  // The entries and payments of the sheet's own days, and only what a duplicate is told by: the ledger can be any size,
  // and a span of years would read all of it (with every note).
  const existing = new Map<string, number>();
  const existingPayments = new Map<string, number>();
  const importedIds = new Set([...imported.values()].map((e) => e.id));
  const importedPaymentIds = new Set(
    [...importedPayments.values()].map((p) => p.id),
  );
  for (const days of chunks([...new Set(dates)])) {
    for (const e of ctx.db
      .select({
        id: costEntries.id,
        bookId: costEntries.bookId,
        date: costEntries.date,
        amountMinor: costEntries.amountMinor,
        currency: costEntries.currency,
        title: costEntries.title,
      })
      .from(costEntries)
      .where(inArray(costEntries.date, days))
      .all()) {
      if (importedIds.has(e.id)) continue;
      const key = entryKey(e);
      existing.set(key, (existing.get(key) ?? 0) + 1);
    }
    for (const p of ctx.db
      .select({
        id: settlements.id,
        bookId: settlements.bookId,
        date: settlements.date,
        fromUserId: settlements.fromUserId,
        toUserId: settlements.toUserId,
        amountMinor: settlements.amountMinor,
        currency: settlements.currency,
      })
      .from(settlements)
      .where(inArray(settlements.date, days))
      .all()) {
      if (importedPaymentIds.has(p.id)) continue;
      // A payment with a person outside the household (a group book) is never a row of a sheet.
      if (p.fromUserId === null || p.toUserId === null) continue;
      const key = paymentKey({
        ...p,
        fromUserId: p.fromUserId,
        toUserId: p.toUserId,
      });
      existingPayments.set(key, (existingPayments.get(key) ?? 0) + 1);
    }
  }
  const take = (map: Map<string, number>, key: string) => {
    const n = map.get(key) ?? 0;
    if (n === 0) return false;
    map.set(key, n - 1);
    return true;
  };

  // A payment is left out when the request says `payments: skip`, and when the caller may not record it.
  const paymentLeftOut = (plan: RowPlan) =>
    plan.isPayment &&
    (options.payments === "skip" ||
      (plan.payment !== null &&
        !mayRecordRequest(caller, plan.payment.request)));

  const decisions: Decision[] = [];
  for (const plan of plans) {
    let alreadyImported = false;
    let duplicate = false;
    // The entries booking inserts: those of the row that the caller did not book from this file before.
    let insert = plan.entries;
    const keys = rowKeys.get(plan.row);
    const earlier = keys
      ? earlierOf(
          ctx,
          plan,
          keys.entries.map((k) => imported.get(k)),
          importedPayments.get(keys.payment),
        )
      : null;
    if (earlier?.kind === "imported") {
      alreadyImported = true;
      insert = [];
      if (earlier.warning) plan.warnings.push(earlier.warning);
    } else if (earlier?.kind === "partial") {
      plan.errors.push({
        field: null,
        code: "imported_partially",
        message:
          "Part of this row was booked from this file before with other values and part of it is missing; leave the row out, or delete what was booked to book it again",
        value: null,
      });
      plan.entries = [];
      insert = [];
    } else if (plan.override !== "skip" && plan.entries.length > 0) {
      // Nothing of the row was booked from this file, or a part deleted since that completes it as it was booked.
      if (earlier?.kind === "complete") insert = earlier.insert;
      const hits = insert.map((e) => take(existing, entryKey(e.display)));
      duplicate = hits.every(Boolean);
      if (!duplicate && hits.some(Boolean)) {
        plan.warnings.push({
          field: null,
          code: "partial_duplicate",
          message: "Some of the entries of this row exist already",
          value: null,
        });
      }
    } else if (
      plan.override !== "skip" &&
      plan.payment &&
      !paymentLeftOut(plan)
    ) {
      // A payment that is left out is no duplicate of anything: it is not booked either way.
      duplicate = take(existingPayments, paymentKey(plan.payment.display));
    }

    let skipReason: CostImportSkipReason | null = null;
    if (plan.override === "skip") skipReason = "override";
    else if (alreadyImported) skipReason = "already_imported";
    else if (plan.errors.length > 0) skipReason = "invalid";
    else if (paymentLeftOut(plan)) skipReason = "payments_skipped";
    else if (duplicate && !options.includeDuplicates) skipReason = "duplicate";
    decisions.push({
      plan,
      insert,
      action: skipReason ? "skip" : plan.isPayment ? "payment" : "entry",
      skipReason,
      duplicate,
      alreadyImported,
    });
  }

  // Tags: those the booked rows name and that do not exist are created when booking, as long as there is room.
  const tagRows = ctx.db
    .select({ id: costTags.id, name: costTags.name })
    .from(costTags)
    .all();
  const existingTags = new Map(tagRows.map((t) => [nameKey(t.name), t]));
  let room = MAX_COST_TAGS - tagRows.length;
  const newTags = new Map<string, { text: string; count: number }>();
  for (const d of decisions) {
    if (d.action !== "entry") continue;
    const fresh = d.plan.tags.filter((t) => !existingTags.has(nameKey(t)));
    const unseen = fresh.filter((t) => !newTags.has(nameKey(t)));
    if (unseen.length > room) {
      d.plan.errors.push({
        field: "tags",
        code: "tag_limit",
        message: `There is no room for more tags (at most ${MAX_COST_TAGS})`,
        value: unseen.join(", ").slice(0, 100),
      });
      d.plan.entries = [];
      d.insert = [];
      d.action = "skip";
      d.skipReason = "invalid";
      continue;
    }
    room -= unseen.length;
    for (const t of fresh) {
      const hit = newTags.get(nameKey(t));
      if (hit) hit.count++;
      else newTags.set(nameKey(t), { text: t, count: 1 });
    }
  }

  const invalid = decisions.filter((d) => d.skipReason === "invalid");
  const toBook = decisions.filter((d) => d.action !== "skip");
  if (!options.dryRun && invalid.length > 0 && !options.skipInvalid) {
    throw new CostImportError("invalid_rows", {
      invalid: invalid.length,
      errors: invalid.slice(0, 20).map((d) => ({
        row: d.plan.row,
        ...d.plan.errors[0],
      })),
    });
  }

  let booked: CostImportResult["booked"] = null;
  if (!options.dryRun) {
    booked = book(ctx, toBook, newTags, existingTags, userId);
  }

  // Counts and totals over the whole sheet.
  const totals = new Map<
    string,
    {
      currency: string;
      entries: number;
      amountMinor: number;
      payments: number;
      paymentsMinor: number;
    }
  >();
  const totalOf = (currency: string) => {
    let t = totals.get(currency);
    if (!t) {
      t = {
        currency,
        entries: 0,
        amountMinor: 0,
        payments: 0,
        paymentsMinor: 0,
      };
      totals.set(currency, t);
    }
    return t;
  };
  let entries = 0;
  let payments = 0;
  let otherCurrency = 0;
  for (const d of toBook) {
    if (d.plan.payment && d.action === "payment") {
      payments++;
      const t = totalOf(d.plan.payment.display.currency);
      t.payments++;
      t.paymentsMinor += d.plan.payment.display.amountMinor;
      if (d.plan.payment.display.currency !== household.currency)
        otherCurrency++;
    } else {
      for (const e of d.insert) {
        entries++;
        const t = totalOf(e.display.currency);
        t.entries++;
        t.amountMinor += e.display.amountMinor;
      }
      if (d.insert.some((e) => e.display.currency !== household.currency))
        otherCurrency++;
    }
  }
  const unmatchedCategories = new Map<
    string,
    { text: string; count: number }
  >();
  const unmatchedBooks = new Map<string, { text: string; count: number }>();
  const unmatchedPeople = new Map<string, { text: string; count: number }>();
  for (const d of decisions) {
    if (d.plan.unmatched.category)
      tally(unmatchedCategories, d.plan.unmatched.category);
    if (d.plan.unmatched.book) tally(unmatchedBooks, d.plan.unmatched.book);
    for (const p of d.plan.unmatched.people) tally(unmatchedPeople, p);
  }
  // The request's map entries that resolved texts of the sheet, with the rows they resolved.
  const mappedRows = {
    categories: new Map<string, number>(),
    books: new Map<string, number>(),
    people: new Map<string, number>(),
  };
  const add = (map: Map<string, number>, key: string) =>
    map.set(key, (map.get(key) ?? 0) + 1);
  for (const d of decisions) {
    if (d.plan.mapped.category)
      add(mappedRows.categories, d.plan.mapped.category);
    if (d.plan.mapped.book) add(mappedRows.books, d.plan.mapped.book);
    for (const key of d.plan.mapped.people) add(mappedRows.people, key);
  }
  const mappedList = <T>(
    rowsByKey: Map<string, number>,
    texts: Map<string, string>,
    target: (key: string) => T,
  ) =>
    [...rowsByKey]
      .map(([key, count]) => ({
        text: texts.get(key) as string,
        count,
        ...target(key),
      }))
      .sort((a, b) => b.count - a.count || compareIds(a.text, b.text));

  // The rows a client sees: the window it asked for, and those that need a look.
  const footerPlans: Decision[] = dataRows
    .filter((r) => footers.has(r.r))
    .map((r) => ({
      plan: {
        row: r.r + 1,
        override: null,
        isPayment: false,
        summary: {
          date: null,
          // The total word names the line (Splitwise's starts with a date).
          title:
            totalWordOf(r.cells, columns) ??
            r.cells
              .map((c) => sampleText(c, parsed.date1904))
              .find((t) => t !== null) ??
            null,
          amountMinor: null,
          currency: null,
        },
        entries: [],
        payment: null,
        errors: [],
        warnings: [],
        unmatched: { category: null, book: null, people: [] },
        mapped: { category: null, book: null, people: [] },
        tags: [],
      },
      insert: [],
      action: "skip",
      skipReason: "footer",
      duplicate: false,
      alreadyImported: false,
    }));
  const listed = [...decisions, ...footerPlans];
  const toWire = (d: Decision): CostImportRow => ({
    row: d.plan.row,
    action: d.action,
    skipReason: d.skipReason,
    summary: d.plan.summary,
    entries: d.plan.entries.map((e) => e.display),
    payment: d.plan.payment?.display ?? null,
    duplicate: d.duplicate,
    alreadyImported: d.alreadyImported,
    errors: d.plan.errors,
    warnings: d.plan.warnings,
  });
  const offset = options.preview?.offset ?? 0;
  const limit = options.preview?.limit ?? 100;
  // Total lines are listed too: the person sees what was left out.
  const attention = [
    ...decisions.filter(
      (d) =>
        d.plan.errors.length > 0 || d.plan.warnings.length > 0 || d.duplicate,
    ),
    ...footerPlans,
  ];

  const columnInfo = Array.from({ length: width }, (_, c) => {
    const cells = bodyRows.map((r) => r.cells[c] ?? null);
    const samples: string[] = [];
    for (const cell of cells) {
      const text = sampleText(cell, parsed.date1904);
      if (text !== null) samples.push(text);
      if (samples.length >= COST_IMPORT_SAMPLES) break;
    }
    return {
      index: c,
      letter: columnLetter(c),
      header: (headers[c] ?? "").slice(0, 200),
      samples,
      kind: columnKind(cells.slice(0, 200), parsed.date1904, today),
    };
  });

  return {
    dryRun: options.dryRun,
    file: {
      format: parsed.format,
      bytes: input.bytes,
      sha256: fileSha,
      date1904: parsed.date1904,
      delimiter: parsed.delimiter,
    },
    sheets: parsed.sheets,
    sheet: parsed.sheet,
    layout: proposal.layout,
    headerRow: header + 1,
    columns: columnInfo,
    mapping: {
      columns,
      persons,
      dateOrder: options.mapping?.dateOrder ?? null,
      decimalSeparator: options.mapping?.decimalSeparator ?? null,
    },
    dates: {
      order: dateOrder,
      needsOrder: plans.some((p) =>
        p.errors.some((e) => e.code === "date_ambiguous"),
      ),
    },
    amounts: {
      separator: decimalSeparator,
      needsSeparator: plans.some((p) =>
        p.errors.some((e) => e.code === "amount_ambiguous"),
      ),
    },
    defaults: {
      bookId: defaultBook.id,
      paidByUserId: defaultPayer,
      category: rowCtx.defaults.category,
      currency: rowCtx.defaults.currency,
      splitMode: rowCtx.defaults.splitMode,
    },
    rows: listed.slice(offset, offset + limit).map(toWire),
    issues: attention.slice(0, COST_IMPORT_MAX_ISSUES).map(toWire),
    issuesTruncated: attention.length > COST_IMPORT_MAX_ISSUES,
    preview: { offset, limit, total: listed.length },
    counts: {
      rows: decisions.length,
      empty: emptyRows,
      footer: footers.size,
      valid: decisions.length - invalid.length,
      invalid: invalid.length,
      duplicates: decisions.filter((d) => d.duplicate).length,
      alreadyImported: decisions.filter((d) => d.alreadyImported).length,
      entryRows: toBook.filter((d) => d.action === "entry").length,
      payments,
      skipped: decisions.length - toBook.length,
      skippedBy: Object.fromEntries(
        DATA_SKIP_REASONS.map((reason) => [
          reason,
          decisions.filter((d) => d.skipReason === reason).length,
        ]),
      ) as Record<(typeof DATA_SKIP_REASONS)[number], number>,
      entries,
      severalPayers: decisions.filter(
        (d) =>
          d.action === "entry" &&
          d.plan.warnings.some((w) => w.code === "several_payers"),
      ).length,
      otherCurrency,
      warnings: decisions.filter((d) => d.plan.warnings.length > 0).length,
    },
    totals: [...totals.values()].sort((a, b) =>
      compareIds(a.currency, b.currency),
    ),
    unmatched: {
      categories: countList(unmatchedCategories),
      books: countList(unmatchedBooks),
      people: countList(unmatchedPeople),
    },
    mapped: {
      categories: mappedList(
        mappedRows.categories,
        mapTexts.categories,
        (key) => ({
          category: categoryMap.get(key) as CostCategory,
        }),
      ),
      books: mappedList(mappedRows.books, mapTexts.books, (key) => ({
        bookId: (bookMap.get(key) as BookInfo).id,
      })),
      people: mappedList(mappedRows.people, mapTexts.people, (key) => ({
        userId: personMap.get(key) ?? null,
      })),
    },
    newTags: [...newTags.values()],
    booked,
  };
}

/**
 * Books the rows in one transaction: new tags, then every entry and every payment, in sheet order, through the bulk path
 * (`bulk.ts`), which books exactly what `insertCost` and `createSettlement` book. Any failure rolls everything back. The
 * keys were looked up just before in the same synchronous run, so no other request can have booked one of them since;
 * the unique index on (person, key) still refuses a key twice.
 */
function book(
  ctx: Ctx,
  rows: readonly Decision[],
  newTags: ReadonlyMap<string, { text: string; count: number }>,
  existingTags: ReadonlyMap<string, { id: string; name: string }>,
  userId: string,
): NonNullable<CostImportResult["booked"]> {
  return ctx.db.transaction((tx) => {
    const inner: Ctx = { db: tx as unknown as DB, now: ctx.now };
    const tagIds = new Map([...existingTags].map(([key, t]) => [key, t.id]));
    let tagsCreated = 0;
    for (const [key, tag] of newTags) {
      tagIds.set(
        key,
        createCostTag(inner, { name: tag.text, color: "gray" }).id,
      );
      tagsCreated++;
    }
    const costs: CreateCostRequest[] = [];
    const payments: CreateSettlementRequest[] = [];
    for (const d of rows) {
      if (d.action === "payment" && d.plan.payment) {
        payments.push(d.plan.payment.request);
        continue;
      }
      const ids = d.plan.tags.map((t) => tagIds.get(nameKey(t)) as string);
      for (const e of d.insert) {
        costs.push(ids.length > 0 ? { ...e.request, tagIds: ids } : e.request);
      }
    }
    const entries = insertCostsInBulk(inner, costs, userId).length;
    const recorded = insertSettlementsInBulk(inner, payments, userId).length;
    const years = new Set<number>();
    for (const c of costs) if (c.date) years.add(Number(c.date.slice(0, 4)));
    for (const p of payments) if (p.date) years.add(Number(p.date.slice(0, 4)));
    return {
      entries,
      payments: recorded,
      tagsCreated,
      years: [...years].sort((a, b) => a - b),
    };
  });
}
