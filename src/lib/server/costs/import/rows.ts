import {
  COST_CATEGORY_COUNTS_AS_EXPENSE,
  type CostBookSplitMode,
  type CostCategory,
  type CostDeductible,
  type CostImportDateOrder,
  type CostImportField,
  type CostImportRowAction,
  type CostImportRowCode,
  type CostSplitMode,
} from "#lib/api/enums.ts";
import type {
  CostImportPlannedEntry,
  CostImportPlannedPayment,
} from "#lib/api/schemas/cost-import.ts";
import { COST_TAG_NAME_MAX } from "#lib/api/schemas/cost-tags.ts";
import {
  COST_NOTES_MAX,
  COST_PAYEE_MAX,
  COST_TITLE_MAX,
  MAX_COST_MINOR,
  createCostRequestSchema,
  type CreateCostRequest,
} from "#lib/api/schemas/costs.ts";
import {
  SETTLEMENT_NOTE_MAX,
  createSettlementRequestSchema,
  type CreateSettlementRequest,
} from "#lib/api/schemas/settlements.ts";
import { nameKey } from "#lib/costs/names.ts";
import { compareIds, currencyExponent } from "#lib/money.ts";
import { amountsFor, sharesFor, type Person } from "../split";
import { PAYMENT_CATEGORY_TEXTS, categoryOfText } from "./categories";
import {
  FINE,
  amountOfCell,
  booleanOfCell,
  currencyOfText,
  dateOfCell,
  minorOfFine,
  readAmountText,
  textOfCell,
} from "./cells";
import type { Cell } from "./grid";
import {
  memberOfName,
  normalizeHeader,
  type ColumnField,
  type ColumnMap,
  type Member,
  type PersonsMapping,
} from "./headers";
import {
  partsFromAmounts,
  partsFromPercents,
  partsFromWeights,
  splitAmongPayers,
  splitForParts,
  type PartsResult,
  type PersonValue,
} from "./persons";

export interface Issue {
  field: CostImportField | null;
  code: CostImportRowCode;
  message: string;
  value: string | null;
}

export interface BookInfo {
  id: string;
  name: string;
  slug: string;
  archived: boolean;
  taxRelevant: boolean;
  defaultSplitMode: CostBookSplitMode;
}

/** Everything a row is read against, the same for every row of a sheet. */
export interface RowContext {
  today: string;
  date1904: boolean;
  columns: ColumnMap;
  persons: PersonsMapping;
  dateOrder: CostImportDateOrder | null;
  decimalSeparator: "." | "," | null;
  defaults: {
    book: BookInfo;
    paidByUserId: string | null;
    category: CostCategory;
    currency: string;
    splitMode: CostBookSplitMode | null;
  };
  /** Every household member, by user id. */
  people: Person[];
  members: Member[];
  /** The request's maps, keyed by normalized text (`normalizeHeader`). */
  personMap: ReadonlyMap<string, string | null>;
  categoryMap: ReadonlyMap<string, CostCategory>;
  bookMap: ReadonlyMap<string, BookInfo>;
  /** A book by the map, its name or its slug. */
  bookOfText: (text: string) => BookInfo | undefined;
  assetOfText: (text: string) => string | undefined;
  roomOfText: (text: string) => string | undefined;
  defectOfText: (text: string) => string | undefined;
  overrides: ReadonlyMap<number, CostImportRowAction>;
  /** The idempotency key of a part of a row (`e0`, `e1`, ... for entries, `p` for a payment). */
  keyOf: (row: number, part: string) => string;
}

export interface PlannedEntry {
  /** What `recordCost` gets, without the tag ids (tags that do not exist yet are created when booking). */
  request: CreateCostRequest;
  display: CostImportPlannedEntry;
}

export interface PlannedPayment {
  request: CreateSettlementRequest;
  display: CostImportPlannedPayment;
}

export interface RowPlan {
  /** As the spreadsheet numbers it. */
  row: number;
  override: CostImportRowAction | null;
  isPayment: boolean;
  summary: {
    date: string | null;
    title: string | null;
    amountMinor: number | null;
    currency: string | null;
  };
  entries: PlannedEntry[];
  payment: PlannedPayment | null;
  errors: Issue[];
  warnings: Issue[];
  /** Texts of the row that matched nothing (payer and recipient once each). */
  unmatched: { category: string | null; book: string | null; people: string[] };
  /** The keys (normalized texts) of the request's map entries that resolved a text of the row, once each. */
  mapped: { category: string | null; book: string | null; people: string[] };
  /** The tag names of the row, once each. */
  tags: string[];
}

/** What says that a row is a payment between two people, in a type column or as the title. */
export const PAYMENT_WORDS = new Set([
  "zahlung",
  "payment",
  "rückzahlung",
  "repayment",
  "ausgleich",
  "ausgleichszahlung",
  "schuldenausgleich",
  "überweisung",
  "transfer",
  "settle up",
  "settlement",
]);

const DEDUCTIBLE_TEXTS = new Map<string, CostDeductible>([
  ["unknown", "unknown"],
  ["unbekannt", "unknown"],
  ["maintenance", "maintenance"],
  ["unterhalt", "maintenance"],
  ["werterhaltend", "maintenance"],
  ["investment", "investment"],
  ["investition", "investment"],
  ["wertvermehrend", "investment"],
  ["no", "no"],
  ["nein", "no"],
  ["nicht abzugsfähig", "no"],
]);

const SPLIT_TEXTS = new Map<string, CostSplitMode>([
  ["ownership", "ownership"],
  ["eigentum", "ownership"],
  ["nach eigentum", "ownership"],
  ["equal", "equal"],
  ["gleich", "equal"],
  ["gleichmässig", "equal"],
  ["gleichmäßig", "equal"],
  ["none", "none"],
  ["keine", "none"],
  ["nicht geteilt", "none"],
  ["custom", "custom"],
  ["individuell", "custom"],
]);

/** Fields a payment between two people does not use: their errors do not stop it. */
const NOT_FOR_PAYMENTS = new Set<CostImportField | null>([
  "tags",
  "split",
  "countsAsExpense",
  "deductible",
]);

const clip = (text: string | null) =>
  text === null ? null : text.length > 100 ? `${text.slice(0, 100)}…` : text;

/** A dash alone stands for "nothing" (Splid writes one for no date and no category). */
const isPlaceholder = (text: string) => {
  if (text.length > 8) return false;
  const t = text.trim();
  return t === "-" || t === "–" || t === "—";
};

const issue = (
  field: CostImportField | null,
  code: CostImportRowCode,
  message: string,
  value: string | null = null,
): Issue => ({ field, code, message, value: clip(value) });

const PERSONS = "persons" as const;

function exponentOf(currency: string): number {
  try {
    return currencyExponent(currency);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return 2;
  }
}

interface PersonRow {
  /** Magnitudes. */
  share: PersonValue[];
  /** Magnitudes. */
  paid: PersonValue[];
  /** Signed: positive paid more than their share. */
  net: PersonValue[];
}

/**
 * The values of the per-person columns, added up per member and role. A column of somebody who is not a member must be
 * empty or zero; shares and payments are read as magnitudes and must not mix signs (a refund may be written negative).
 */
function readPersons(
  cells: readonly Cell[],
  ctx: RowContext,
  exponent: number,
  errors: Issue[],
): PersonRow {
  const sums = {
    share: new Map<string, number>(),
    paid: new Map<string, number>(),
    net: new Map<string, number>(),
  };
  for (const column of ctx.persons.columns) {
    const cell = cells[column.column] ?? null;
    if (cell === null) continue;
    const unit =
      column.role === "share" && ctx.persons.shareUnit !== "amount"
        ? 2
        : exponent;
    const value = amountOfCell(cell, unit, ctx.decimalSeparator);
    const text = textOfCell(cell, ctx.date1904);
    if (value === null) continue;
    if (!value.ok) {
      errors.push(
        value.ambiguous
          ? issue(
              PERSONS,
              "amount_ambiguous",
              "The value reads both ways (1.234 or 1,234); set the decimal separator",
              text,
            )
          : issue(PERSONS, "invalid_share", "Not an amount", text),
      );
      continue;
    }
    if (value.fine === 0) continue;
    if (column.userId === null) {
      errors.push(
        issue(
          PERSONS,
          "non_member_value",
          "A column of somebody who is not a member of the household has a value",
          text,
        ),
      );
      continue;
    }
    const map = sums[column.role];
    map.set(column.userId, (map.get(column.userId) ?? 0) + value.fine);
  }
  const magnitudes = (map: Map<string, number>): PersonValue[] => {
    const values = [...map.entries()].filter(([, v]) => v !== 0);
    const positive = values.some(([, v]) => v > 0);
    const negative = values.some(([, v]) => v < 0);
    if (positive && negative) {
      errors.push(
        issue(
          PERSONS,
          "invalid_share",
          "Positive and negative values in one row",
        ),
      );
      return [];
    }
    return values.map(([userId, fine]) => ({ userId, fine: Math.abs(fine) }));
  };
  return {
    share: magnitudes(sums.share),
    paid: magnitudes(sums.paid),
    net: [...sums.net.entries()].map(([userId, fine]) => ({ userId, fine })),
  };
}

function sharesOf(
  absMinor: number,
  values: PersonValue[],
  unit: PersonsMapping["shareUnit"],
): PartsResult {
  if (unit === "percent") return partsFromPercents(absMinor, values);
  if (unit === "weight") return partsFromWeights(absMinor, values);
  return partsFromAmounts(absMinor, values);
}

type NetResult =
  | {
      ok: true;
      payer: string;
      parts: Map<string, number>;
      weighted: boolean;
    }
  | { ok: false; code: "payer_undetermined" | "shares_do_not_add_up" };

/**
 * Splitwise's columns: each person's balance change (paid minus share). With one payer it is fully determined: the payer
 * paid the whole amount, everybody's share is what they paid minus their change. The payer is the payer column's person,
 * else the one person whose balance went up; nobody or several is `payer_undetermined`. The changes must cancel out
 * within one minor unit per person.
 */
function netSplit(
  absMinor: number,
  refund: boolean,
  values: readonly PersonValue[],
  payerOfColumn: string | null,
): NetResult {
  const sign = refund ? -1 : 1;
  const nonzero = values.filter((v) => v.fine !== 0);
  const total = nonzero.reduce((acc, v) => acc + v.fine, 0);
  if (Math.abs(total) > Math.max(1, nonzero.length) * FINE) {
    return { ok: false, code: "shares_do_not_add_up" };
  }
  const gained = nonzero.filter((v) => sign * v.fine > 0);
  const payer =
    payerOfColumn ?? (gained.length === 1 ? gained[0]!.userId : null);
  if (payer === null) return { ok: false, code: "payer_undetermined" };
  const change = new Map(nonzero.map((v) => [v.userId, sign * v.fine]));
  const people = new Set([...change.keys(), payer]);
  const shares: PersonValue[] = [];
  for (const userId of people) {
    const share =
      (userId === payer ? absMinor * FINE : 0) - (change.get(userId) ?? 0);
    if (share < -FINE) return { ok: false, code: "shares_do_not_add_up" };
    if (share > 0) shares.push({ userId, fine: share });
  }
  const parts = partsFromAmounts(absMinor, shares);
  if (!parts.ok) return { ok: false, code: "shares_do_not_add_up" };
  return { ok: true, payer, parts: parts.parts, weighted: parts.weighted };
}

/**
 * Reads one data row of a sheet with the mapping: what it would book (one entry, one per payer, or a payment between
 * two people), and its errors and warnings. Nothing is looked up in the database here beyond what `ctx` carries.
 */
export function interpretRow(
  cells: readonly Cell[],
  rowNumber: number,
  ctx: RowContext,
): RowPlan {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const unmatched: RowPlan["unmatched"] = {
    category: null,
    book: null,
    people: [],
  };
  const mapped: RowPlan["mapped"] = { category: null, book: null, people: [] };
  const cellOf = (field: ColumnField): Cell => {
    const c = ctx.columns[field];
    const cell = c === null ? null : (cells[c] ?? null);
    return typeof cell === "string" && isPlaceholder(cell) ? null : cell;
  };
  const textOf = (field: ColumnField) =>
    textOfCell(cellOf(field), ctx.date1904);
  const override = ctx.overrides.get(rowNumber) ?? null;

  // Currency first: the amount's precision depends on it.
  let currency = ctx.defaults.currency;
  const amountCell = cellOf("amount");
  const peek =
    typeof amountCell === "string"
      ? readAmountText(amountCell, ctx.decimalSeparator)
      : null;
  const currencyText = textOf("currency");
  if (currencyText !== null) {
    const code = currencyOfText(currencyText);
    if (code) currency = code;
    else {
      errors.push(
        issue("currency", "invalid_currency", "Not a currency", currencyText),
      );
    }
  } else if (peek?.ok && peek.currency) {
    currency = peek.currency;
  }
  const exponent = exponentOf(currency);

  // Book.
  let book = ctx.defaults.book;
  const bookText = textOf("book");
  if (bookText !== null) {
    const key = normalizeHeader(bookText);
    if (key !== "" && ctx.bookMap.has(key)) mapped.book = key;
    const hit = ctx.bookOfText(bookText);
    if (!hit) {
      unmatched.book = bookText;
      errors.push(
        issue("book", "unknown_book", "No cost book of that name", bookText),
      );
    } else if (hit.archived) {
      errors.push(
        issue("book", "book_archived", "The cost book is archived", bookText),
      );
    } else book = hit;
  }

  // Amount.
  let amountMinor: number | null = null;
  const amount = amountOfCell(amountCell, exponent, ctx.decimalSeparator);
  const amountText = textOfCell(amountCell, ctx.date1904);
  if (amount === null) {
    errors.push(issue("amount", "missing_value", "The amount is missing"));
  } else if (!amount.ok) {
    errors.push(
      amount.ambiguous
        ? issue(
            "amount",
            "amount_ambiguous",
            "The amount reads both ways (1.234 or 1,234); set the decimal separator",
            amountText,
          )
        : issue("amount", "invalid_amount", "Not an amount", amountText),
    );
  } else if (amount.percent) {
    errors.push(
      issue(
        "amount",
        "invalid_amount",
        "A percentage is not an amount",
        amountText,
      ),
    );
  } else {
    const rounded = minorOfFine(amount.fine);
    if (rounded === 0) {
      errors.push(
        issue("amount", "zero_amount", "The amount is zero", amountText),
      );
    } else if (Math.abs(rounded) > MAX_COST_MINOR) {
      errors.push(
        issue(
          "amount",
          "amount_out_of_range",
          "The amount is too large",
          amountText,
        ),
      );
    } else {
      amountMinor = rounded;
      if (amount.fine % FINE !== 0) {
        warnings.push(
          issue(
            "amount",
            "amount_rounded",
            `The amount has more decimals than ${currency} has and was rounded`,
            amountText,
          ),
        );
      }
    }
  }

  // Date.
  let date: string | null = null;
  let dateCell = cellOf("date");
  if (dateCell === null && cellOf("createdOn") !== null) {
    dateCell = cellOf("createdOn");
    warnings.push(
      issue(
        "date",
        "date_from_created",
        "No date: the day the row was created is taken",
        textOfCell(dateCell, ctx.date1904),
      ),
    );
  }
  const read = dateOfCell(dateCell, {
    date1904: ctx.date1904,
    order: ctx.dateOrder,
    today: ctx.today,
  });
  if (read === null) {
    errors.push(issue("date", "missing_value", "The date is missing"));
  } else if (!read.ok) {
    const message =
      read.code === "date_ambiguous"
        ? "The date reads both ways (day or month first); set the date order"
        : read.code === "date_out_of_range"
          ? "The date is before 1990 or more than a year ahead"
          : "Not a date";
    errors.push(
      issue("date", read.code, message, textOfCell(dateCell, ctx.date1904)),
    );
  } else date = read.date;

  // Texts.
  let payee = textOf("payee");
  if (payee !== null && payee.length > COST_PAYEE_MAX) {
    warnings.push(
      issue(
        "payee",
        "payee_truncated",
        `The payee was cut to ${COST_PAYEE_MAX} characters`,
      ),
    );
    payee = payee.slice(0, COST_PAYEE_MAX).trim();
  }
  let notes = textOf("notes");
  if (notes !== null && notes.length > COST_NOTES_MAX) {
    warnings.push(
      issue(
        "notes",
        "notes_truncated",
        `The notes were cut to ${COST_NOTES_MAX} characters`,
      ),
    );
    notes = notes.slice(0, COST_NOTES_MAX).trim();
  }
  let title = textOf("title");
  if (title !== null && title.length > COST_TITLE_MAX) {
    warnings.push(
      issue(
        "title",
        "title_truncated",
        `The title was cut to ${COST_TITLE_MAX} characters`,
        title,
      ),
    );
    title = title.slice(0, COST_TITLE_MAX).trim();
  }

  // Category.
  let category = ctx.defaults.category;
  const categoryText = textOf("category");
  const paymentCategory =
    categoryText !== null &&
    PAYMENT_CATEGORY_TEXTS.has(normalizeHeader(categoryText));
  if (categoryText !== null && !paymentCategory) {
    const key = normalizeHeader(categoryText);
    if (key !== "" && ctx.categoryMap.has(key)) mapped.category = key;
    const hit = categoryOfText(categoryText, ctx.categoryMap);
    if (hit) category = hit;
    else unmatched.category = categoryText;
  }

  // The per-person columns, read before the payer column that they may make a mere label.
  const mode = ctx.persons.mode;
  const before = errors.length;
  const values = readPersons(cells, ctx, exponent, errors);
  // A value that could not be read is the row's error; what the others add up to then says nothing more.
  const valuesUnreadable = errors
    .slice(before)
    .some((e) => e.code !== "non_member_value");

  // People named by text.
  const personOf = (field: "payer" | "recipient"): string | null => {
    const text = textOf(field);
    if (text === null) return null;
    const userId = memberOfName(text, ctx.members, ctx.personMap);
    const key = normalizeHeader(text);
    const byMap = key !== "" && ctx.personMap.has(key);
    if (byMap && !mapped.people.includes(key)) mapped.people.push(key);
    if (
      userId === undefined &&
      !unmatched.people.some((p) =>
        key === "" ? p === text : normalizeHeader(p) === key,
      )
    ) {
      unmatched.people.push(text);
    }
    if (userId === undefined || userId === null) {
      errors.push(
        issue(
          field,
          "unknown_person",
          userId === null
            ? "Not a member of the household"
            : "Nobody of that name",
          text,
        ),
      );
    }
    return userId ?? null;
  };
  // When the paid columns say who paid, the payer column is only a label (Splid writes "Anna, Ben" there).
  const paidDecides =
    mode === "paid_and_share" && values.paid.some((v) => v.fine > 0);
  const payerOfColumn = paidDecides ? null : personOf("payer");
  const recipient = personOf("recipient");
  let payer: string | null =
    paidDecides || textOf("payer") !== null
      ? payerOfColumn
      : ctx.defaults.paidByUserId;

  // Tags.
  const tags: string[] = [];
  const tagText = textOf("tags");
  if (tagText !== null) {
    const seen = new Set<string>();
    for (const raw of tagText.split(/[,;]/)) {
      const name = raw.trim();
      if (name === "" || seen.has(nameKey(name))) continue;
      seen.add(nameKey(name));
      if (name.length > COST_TAG_NAME_MAX) {
        errors.push(
          issue(
            "tags",
            "tag_invalid",
            `A tag name has more than ${COST_TAG_NAME_MAX} characters`,
            name,
          ),
        );
      } else tags.push(name);
    }
    if (tags.length > 10) {
      errors.push(
        issue(
          "tags",
          "too_many_tags",
          "An entry takes at most 10 tags",
          tagText,
        ),
      );
    }
  }

  // Columns the hauswart CSV has.
  let splitOfColumn: Exclude<CostSplitMode, "custom"> | null = null;
  const splitText = textOf("split");
  if (splitText !== null) {
    const mode = SPLIT_TEXTS.get(normalizeHeader(splitText));
    if (!mode) {
      errors.push(issue("split", "invalid_value", "Not a split", splitText));
    } else if (mode === "custom") {
      warnings.push(
        issue(
          "split",
          "split_not_reproduced",
          "The sheet has no shares for a custom split; the book's split applies",
          splitText,
        ),
      );
    } else splitOfColumn = mode as Exclude<CostSplitMode, "custom">;
  }
  let countsAsExpense: boolean | undefined;
  const expenseCell = cellOf("countsAsExpense");
  const expense = booleanOfCell(expenseCell);
  if (expense === undefined) {
    errors.push(
      issue(
        "countsAsExpense",
        "invalid_value",
        "Not yes or no",
        textOfCell(expenseCell),
      ),
    );
  } else if (expense !== null) countsAsExpense = expense;
  let deductible: CostDeductible = "unknown";
  const deductibleText = textOf("deductible");
  if (deductibleText !== null) {
    const hit = DEDUCTIBLE_TEXTS.get(normalizeHeader(deductibleText));
    if (!hit) {
      errors.push(
        issue("deductible", "invalid_value", "Not a tax class", deductibleText),
      );
    } else if (hit !== "unknown" && !book.taxRelevant) {
      warnings.push(
        issue(
          "deductible",
          "deductible_reset",
          "The book is not tax relevant; the tax class stays unknown",
          deductibleText,
        ),
      );
    } else deductible = hit;
  }
  const link = (
    field: "asset" | "room" | "defect",
    find: (text: string) => string | undefined,
    code: CostImportRowCode,
  ): string | null => {
    const text = textOf(field);
    if (text === null) return null;
    const id = find(text);
    if (id === undefined) {
      warnings.push(
        issue(field, code, `No single ${field} of that name; left out`, text),
      );
      return null;
    }
    return id;
  };
  const assetId = link("asset", ctx.assetOfText, "unknown_asset");
  const roomId = link("room", ctx.roomOfText, "unknown_room");
  const defectId = link("defect", ctx.defectOfText, "unknown_defect");

  // The per-person columns.
  const absMinor = amountMinor === null ? null : Math.abs(amountMinor);
  let parts: Map<string, number> | null = null;
  let payers: { userId: string; amountMinor: number }[] | null = null;
  const personErrors: Issue[] = [];
  if (absMinor !== null && (mode === "share" || mode === "paid_and_share")) {
    const result = sharesOf(absMinor, values.share, ctx.persons.shareUnit);
    if (result.ok) {
      parts = result.parts;
      if (result.weighted) {
        warnings.push(
          issue(
            PERSONS,
            "shares_as_weights",
            "The shares did not add up to the cent; the amount was divided in proportion",
          ),
        );
      }
    } else {
      personErrors.push(
        issue(
          PERSONS,
          result.code,
          result.code === "no_share"
            ? "Nobody has a share"
            : "The shares do not add up to the amount",
        ),
      );
    }
  }
  if (absMinor !== null && mode === "paid_and_share") {
    const paid = values.paid.filter((v) => v.fine > 0);
    if (paid.length > 0) {
      const result = partsFromAmounts(absMinor, paid);
      if (result.ok) {
        payers = [...result.parts.entries()]
          .sort((a, b) => compareIds(a[0], b[0]))
          .map(([userId, minor]) => ({ userId, amountMinor: minor }));
        if (payers.length === 1) payer = payers[0]!.userId;
        if (result.weighted) {
          warnings.push(
            issue(
              PERSONS,
              "shares_as_weights",
              "What the people paid did not add up to the cent; the amount was divided in proportion",
            ),
          );
        }
      } else {
        personErrors.push(
          issue(
            PERSONS,
            "paid_does_not_add_up",
            "What the people paid does not add up to the amount",
          ),
        );
      }
    } else if (payer === null) {
      personErrors.push(
        issue(
          PERSONS,
          "payer_undetermined",
          "Nobody paid anything in this row and there is no payer",
        ),
      );
    }
  }
  const positive = values.net.filter((v) => v.fine > 0).map((v) => v.userId);
  const negative = values.net.filter((v) => v.fine < 0).map((v) => v.userId);
  if (absMinor !== null && mode === "net") {
    const net = netSplit(
      absMinor,
      (amountMinor as number) < 0,
      values.net,
      payerOfColumn,
    );
    if (net.ok) {
      parts = net.parts;
      payer = net.payer;
      if (net.weighted) {
        warnings.push(
          issue(
            PERSONS,
            "shares_as_weights",
            "The balance changes did not add up to the cent; the amount was divided in proportion",
          ),
        );
      }
    } else {
      personErrors.push(
        issue(
          PERSONS,
          net.code,
          net.code === "payer_undetermined"
            ? "Who paid cannot be told from the balance changes (nobody or several gained); map a payer column"
            : "The balance changes do not add up to the amount",
        ),
      );
    }
  }

  // Is it a payment between two people?
  const sharers = parts ? [...parts.keys()] : [];
  let transfer: { from: string; to: string } | null = null;
  if (mode === "paid_and_share") {
    const paidBy = values.paid.filter((v) => v.fine > 0).map((v) => v.userId);
    const bearers = values.share.filter((v) => v.fine > 0).map((v) => v.userId);
    if (
      paidBy.length === 1 &&
      bearers.length === 1 &&
      paidBy[0] !== bearers[0]
    ) {
      transfer = { from: paidBy[0]!, to: bearers[0]! };
    }
  } else if (mode === "net") {
    // A payment moves the whole amount: the one who gained gained all of it, the one who lost lost all of it (an
    // expense split between two has a gainer and a loser too, but by less than the amount).
    const gain = values.net.find((v) => v.fine > 0)?.fine ?? 0;
    const loss = values.net.find((v) => v.fine < 0)?.fine ?? 0;
    if (
      positive.length === 1 &&
      negative.length === 1 &&
      Math.abs(gain + loss) <= FINE &&
      (absMinor === null || Math.abs(gain - absMinor * FINE) <= FINE)
    ) {
      transfer = { from: positive[0]!, to: negative[0]! };
    }
  } else if (mode === "share") {
    if (payer && sharers.length === 1 && sharers[0] !== payer) {
      transfer = { from: payer, to: sharers[0]! };
    }
  } else if (payer && recipient && recipient !== payer) {
    transfer = { from: payer, to: recipient };
  }
  const kindText = textOf("kind");
  let isPayment = false;
  let looksLikePayment = false;
  if (override === "payment") isPayment = true;
  else if (override === "entry") isPayment = false;
  else if (kindText !== null) {
    isPayment = PAYMENT_WORDS.has(normalizeHeader(kindText));
  } else if (paymentCategory) {
    isPayment = true;
  } else if (
    transfer &&
    title !== null &&
    PAYMENT_WORDS.has(normalizeHeader(title))
  ) {
    isPayment = true;
  } else if (transfer) {
    looksLikePayment = true;
  }

  const summary = {
    date,
    title: title ?? payee,
    amountMinor,
    currency,
  };
  const base = {
    row: rowNumber,
    override,
    isPayment,
    summary,
    unmatched,
    mapped,
    tags,
  };

  if (isPayment) {
    const kept = errors.filter((e) => !NOT_FOR_PAYMENTS.has(e.field));
    if (!transfer) {
      kept.push(
        issue(
          mode === "none" ? "recipient" : PERSONS,
          "payment_parties",
          "A payment needs exactly one person who paid and one other who received it",
        ),
      );
    }
    if (kept.length > 0 || !transfer || date === null || absMinor === null) {
      return { ...base, entries: [], payment: null, errors: kept, warnings };
    }
    const note = (title ?? notes)?.slice(0, SETTLEMENT_NOTE_MAX).trim() || null;
    const parsed = createSettlementRequestSchema.safeParse({
      bookId: book.id,
      fromUserId: transfer.from,
      toUserId: transfer.to,
      amountMinor: absMinor,
      currency,
      date,
      note,
      idempotencyKey: ctx.keyOf(rowNumber, "p"),
    });
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      kept.push(
        issue(
          null,
          "invalid_value",
          `${first?.path.join(".") || "payment"}: ${first?.message ?? "invalid"}`,
        ),
      );
      return { ...base, entries: [], payment: null, errors: kept, warnings };
    }
    return {
      ...base,
      entries: [],
      payment: {
        request: parsed.data,
        display: {
          bookId: book.id,
          date,
          fromUserId: transfer.from,
          toUserId: transfer.to,
          amountMinor: absMinor,
          currency,
          note,
        },
      },
      errors: [],
      warnings,
    };
  }

  // An entry, or one per payer.
  if (!valuesUnreadable) errors.push(...personErrors);
  if (looksLikePayment) {
    warnings.push(
      issue(
        null,
        "looks_like_payment",
        "One person paid what one other person bears: a payment between the two? It is booked as an entry",
      ),
    );
  }
  if (title === null) {
    if (payee !== null) {
      title = payee.slice(0, COST_TITLE_MAX).trim();
      warnings.push(
        issue(
          "title",
          "title_from_payee",
          "The title is empty; the payee is used",
        ),
      );
    } else {
      errors.push(issue("title", "missing_value", "The title is missing"));
    }
  }
  if (payers && payers.length > 1) {
    warnings.push(
      issue(
        "payer",
        "several_payers",
        `${payers.length} people paid: one entry is booked per payer, each with its part of the shares`,
      ),
    );
  }
  if (
    errors.length > 0 ||
    date === null ||
    amountMinor === null ||
    title === null
  ) {
    return { ...base, entries: [], payment: null, errors, warnings };
  }

  const splitMode: Exclude<CostSplitMode, "custom"> | null =
    parts === null
      ? (splitOfColumn ?? ctx.defaults.splitMode ?? book.defaultSplitMode)
      : null;
  // A sheet without a payer column books every entry without one (the preview's `defaults` says so once); a row whose
  // payer cell is empty in a column that has payers is worth a word.
  if (
    splitMode !== null &&
    splitMode !== "none" &&
    payer === null &&
    ctx.columns.payer !== null
  ) {
    warnings.push(
      issue(
        "payer",
        "payer_missing",
        "Nobody paid: the entry counts in no balance until a payer is named",
      ),
    );
  }

  const sign = amountMinor < 0 ? -1 : 1;
  const plans =
    payers && payers.length > 1 && parts
      ? splitAmongPayers(payers, parts).map((p) => ({
          amountMinor: sign * p.amountMinor,
          payer: p.userId as string | null,
          parts: p.parts as Map<string, number> | null,
        }))
      : [{ amountMinor, payer, parts }];

  const entries: PlannedEntry[] = [];
  for (const [j, plan] of plans.entries()) {
    const abs = Math.abs(plan.amountMinor);
    let splitFields: Pick<
      CreateCostRequest,
      "splitMode" | "participantIds" | "shareAmounts"
    >;
    let shown: { userId: string; amountMinor: number }[];
    if (plan.parts) {
      const split = splitForParts(abs, plan.parts, ctx.people);
      splitFields =
        split.splitMode === "equal"
          ? {
              splitMode: "equal",
              ...(split.participantIds
                ? { participantIds: split.participantIds }
                : {}),
            }
          : { splitMode: "custom", shareAmounts: split.shareAmounts };
      shown = [...plan.parts.entries()]
        .sort((a, b) => compareIds(a[0], b[0]))
        .map(([userId, part]) => ({ userId, amountMinor: sign * part }));
    } else {
      const modeOf = splitMode ?? "none";
      splitFields = { splitMode: modeOf };
      shown = amountsFor(plan.amountMinor, sharesFor(modeOf, ctx.people)).map(
        (s) => ({ userId: s.userId, amountMinor: s.amountMinor }),
      );
    }
    const parsed = createCostRequestSchema.safeParse({
      bookId: book.id,
      date,
      title,
      amountMinor: plan.amountMinor,
      currency,
      category,
      payee,
      notes,
      paidByUserId: plan.payer,
      ...splitFields,
      ...(countsAsExpense === undefined ? {} : { countsAsExpense }),
      deductible,
      assetId,
      roomId,
      defectId,
      idempotencyKey: ctx.keyOf(rowNumber, `e${j}`),
    });
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      errors.push(
        issue(
          null,
          "invalid_value",
          `${first?.path.join(".") || "entry"}: ${first?.message ?? "invalid"}`,
        ),
      );
      return { ...base, entries: [], payment: null, errors, warnings };
    }
    const request = parsed.data;
    entries.push({
      request,
      display: {
        bookId: book.id,
        date,
        title,
        amountMinor: plan.amountMinor,
        currency,
        category,
        payee,
        notes,
        paidByUserId: plan.payer,
        splitMode: request.splitMode ?? "none",
        participantIds: request.participantIds ?? null,
        shareAmounts:
          request.shareAmounts?.map((a) => ({
            userId: a.userId as string,
            amountMinor: a.amountMinor,
          })) ?? null,
        parts: shown,
        countsAsExpense:
          request.countsAsExpense ?? COST_CATEGORY_COUNTS_AS_EXPENSE[category],
        deductible,
        tags,
        assetId,
        roomId,
        defectId,
      },
    });
  }
  return { ...base, entries, payment: null, errors, warnings };
}
