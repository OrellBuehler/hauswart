import type { CostImportDateOrder } from "#lib/api/enums.ts";
import { addDays, dayNumber, fromDayNumber, isValidDate } from "#lib/dates.ts";
import type { Cell } from "./grid";

/**
 * Amounts while a sheet is read are counted in "fine" units, 1/10000 of a minor unit, so that values with more decimals
 * than the currency has (Splitwise writes 33.333333) stay exact enough to be weights; they become minor units by
 * largest remainder or by rounding, never through a float sum.
 */
export const FINE = 10_000;
const FINE_DIGITS = 4;

/** A number as plain decimal text with at most 15 significant digits: 19.989999999999998 -> "19.99", 1e-7 -> "0.0000001". */
export function plainDecimal(value: number): string {
  const rounded = Number(value.toPrecision(15));
  const text = String(rounded);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text;
  const [, sign, whole, fraction = "", exp] = m;
  const digits = whole! + fraction;
  const point = whole!.length + Number(exp);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) {
    return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  }
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * A plain decimal ("-1234.5678", digits and at most one point) in fine units of a currency with `exponent` decimals,
 * rounded half away from zero beyond the fine precision. Null when it is too large to count exactly.
 */
export function fineOfDecimal(text: string, exponent: number): number | null {
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(text);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) return null;
  const negative = m[1] === "-";
  const whole = (m[2] ?? "").replace(/^0+(?=\d)/, "");
  const fraction = m[3] ?? "";
  const scale = exponent + FINE_DIGITS;
  const kept = fraction.slice(0, scale).padEnd(scale, "0");
  const roundUp = (fraction[scale] ?? "0") >= "5";
  const digits = `${whole}${kept}`.replace(/^0+(?=\d)/, "");
  if (digits.length > 16) return null;
  let fine = Number(digits) + (roundUp ? 1 : 0);
  if (!Number.isSafeInteger(fine)) return null;
  if (negative) fine = -fine;
  return fine === 0 ? 0 : fine;
}

/** Fine units rounded half away from zero to whole minor units. */
export function minorOfFine(fine: number): number {
  const sign = fine < 0 ? -1 : 1;
  const abs = Math.abs(fine);
  const whole = Math.floor(abs / FINE);
  const rest = abs - whole * FINE;
  const out = sign * (whole + (rest * 2 >= FINE ? 1 : 0));
  return out === 0 ? 0 : out;
}

/** Text longer than this is never an amount or a date: it is refused before any pattern looks at it. */
export const MAX_VALUE_CHARS = 64;

const CURRENCY_SYMBOLS = new Map<string, string>([
  ["€", "EUR"],
  ["$", "USD"],
  ["US$", "USD"],
  ["£", "GBP"],
  ["¥", "JPY"],
  ["FR.", "CHF"],
  ["FR", "CHF"],
  ["SFR.", "CHF"],
  ["SFR", "CHF"],
]);

let isoCodes: Set<string> | undefined;

/** Whether a code is an ISO 4217 currency the runtime knows (`Intl.supportedValuesOf`), so `STK` of "12 Stk" is none. */
export function isCurrencyCode(code: string): boolean {
  isoCodes ??= new Set(Intl.supportedValuesOf("currency"));
  return isoCodes.has(code);
}

/** A symbol or name first (`SFr` is CHF, not "SFR"), then a real ISO 4217 code; null for anything else. */
function currencyOf(token: string): string | null {
  const upper = token.toUpperCase();
  const symbol = CURRENCY_SYMBOLS.get(upper);
  if (symbol) return symbol;
  return /^[A-Z]{3}$/.test(upper) && isCurrencyCode(upper) ? upper : null;
}

/** A currency column's text as an ISO 4217 code: the code itself, or `€`, `$`, `£`, `¥`, `Fr.`, `SFr`; null otherwise. */
export function currencyOfText(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length > 8 ? null : currencyOf(trimmed);
}

export type AmountText =
  | {
      ok: true;
      /** The digits with "." as the decimal point and no grouping, signed. */
      decimal: string;
      currency: string | null;
      percent: boolean;
    }
  | { ok: false; ambiguous: boolean };

const GROUPING = /[\s'’\u00a0\u202f]/g;

/**
 * Reads a text amount: `1'234.50`, `1 234,50`, `1.234,50`, `1,234.50`, `-12.50`, `(12.50)`, `12.50-`, `CHF 12.50`,
 * `12,50 €`, `50 %`. One `.` or `,` followed by exactly three digits (`1.234`) reads both ways: the column or
 * `decimalSeparator` decides, else it is `ambiguous`.
 */
export function readAmountText(
  input: string,
  decimalSeparator: "." | "," | null,
): AmountText {
  let text = input.trim();
  if (text.length > MAX_VALUE_CHARS) return { ok: false, ambiguous: false };
  let currency: string | null = null;
  let negative = false;
  let percent = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  const prefix =
    /^([A-Za-z]{1,3}\.|[A-Za-z]{2,3}\$?|[€$£¥])(?=[\s\d+\-−(.,])\s*/.exec(text);
  if (prefix) {
    const hit = currencyOf(prefix[1]!);
    if (hit) {
      currency = hit;
      text = text.slice(prefix[0].length);
    }
  }
  const suffix = /(?<=[\d\s.,)])\s*([A-Za-z]{2,3}\.?|[€$£¥])$/.exec(text);
  if (suffix && currency === null) {
    const hit = currencyOf(suffix[1]!);
    if (hit) {
      currency = hit;
      text = text.slice(0, -suffix[0].length);
    }
  }
  text = text.trim();
  if (text.endsWith("%")) {
    percent = true;
    text = text.slice(0, -1).trim();
  }
  if (/^[-−]/.test(text)) {
    negative = !negative;
    text = text.slice(1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  } else if (/[-−]$/.test(text)) {
    negative = !negative;
    text = text.slice(0, -1).trim();
  }
  text = text.replace(GROUPING, "");
  if (!/^[\d.,]+$/.test(text) || !/\d/.test(text)) {
    return { ok: false, ambiguous: false };
  }
  const dots = (text.match(/\./g) ?? []).length;
  const commas = (text.match(/,/g) ?? []).length;
  let point: "." | "," | null = null;
  if (dots > 0 && commas > 0) {
    point = text.lastIndexOf(".") > text.lastIndexOf(",") ? "." : ",";
  } else if (dots + commas === 1) {
    const sep = dots === 1 ? "." : ",";
    const [whole, fraction] = text.split(sep) as [string, string];
    if (
      fraction.length === 3 &&
      whole.length >= 1 &&
      whole.length <= 3 &&
      whole !== "0"
    ) {
      if (decimalSeparator === null) return { ok: false, ambiguous: true };
      point = decimalSeparator === sep ? sep : null;
    } else {
      point = sep;
    }
  }
  const grouping =
    point === "." ? "," : point === "," ? "." : dots > 0 ? "." : ",";
  // Grouping separators stand between groups of three digits.
  const parts = text.split(point ?? "\u0000");
  const wholePart = parts[0]!;
  if (parts.length > 2) return { ok: false, ambiguous: false };
  const groups = wholePart.split(grouping);
  if (
    groups.length > 1 &&
    (groups[0] === "" || groups.slice(1).some((g) => g.length !== 3))
  ) {
    return { ok: false, ambiguous: false };
  }
  const digits = groups.join("");
  const fraction = parts[1] ?? "";
  if (/[.,]/.test(fraction)) return { ok: false, ambiguous: false };
  const decimal = `${negative ? "-" : ""}${digits || "0"}${fraction ? `.${fraction}` : ""}`;
  return { ok: true, decimal, currency, percent };
}

/**
 * Which decimal separator the text amounts of a column use, judged from those that read only one way (`12,50`, `1.234,5`,
 * `12.5`): null when none of them decides (or they disagree).
 */
export function columnDecimalSeparator(
  texts: Iterable<string>,
): "." | "," | null {
  let dot = 0;
  let comma = 0;
  for (const raw of texts) {
    if (raw.length > MAX_VALUE_CHARS) continue;
    const text = raw.replace(GROUPING, "");
    const m = /(\d)([.,])(\d+)\D*$/.exec(text);
    if (!m) continue;
    const both = text.includes(".") && text.includes(",");
    if (both) {
      if (m[2] === ".") dot++;
      else comma++;
    } else if (m[3]!.length !== 3) {
      if (m[2] === ".") dot++;
      else comma++;
    }
  }
  if (dot > 0 && comma === 0) return ".";
  if (comma > 0 && dot === 0) return ",";
  return null;
}

export type AmountValue =
  | { ok: true; fine: number; currency: string | null; percent: boolean }
  | { ok: false; ambiguous: boolean };

/** A cell as an amount in fine units of a currency with `exponent` decimals. */
export function amountOfCell(
  cell: Cell,
  exponent: number,
  decimalSeparator: "." | "," | null,
): AmountValue | null {
  if (cell === null) return null;
  if (typeof cell === "number") {
    const fine = fineOfDecimal(plainDecimal(cell), exponent);
    return fine === null
      ? { ok: false, ambiguous: false }
      : { ok: true, fine, currency: null, percent: false };
  }
  if (typeof cell === "object" && "percent" in cell) {
    const fine = fineOfDecimal(plainDecimal(cell.percent * 100), exponent);
    return fine === null
      ? { ok: false, ambiguous: false }
      : { ok: true, fine, currency: null, percent: true };
  }
  if (typeof cell !== "string") return { ok: false, ambiguous: false };
  const read = readAmountText(cell, decimalSeparator);
  if (!read.ok) return read;
  const fine = fineOfDecimal(read.decimal, exponent);
  return fine === null
    ? { ok: false, ambiguous: false }
    : { ok: true, fine, currency: read.currency, percent: read.percent };
}

const EPOCH_1900 = dayNumber("1899-12-30");
const EPOCH_1904 = dayNumber("1904-01-01");

/**
 * The date of a spreadsheet serial, by integer day math: the 1900 system counts from 1899-12-30 (Excel's 1900 leap day
 * makes serials below 61 wrong, so they are refused), the 1904 system from 1904-01-01. The time of day is dropped.
 */
export function serialToDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial)) return null;
  const day = Math.floor(serial);
  if (!date1904 && day < 61) return null;
  if (day < 0 || day > 2_958_465) return null;
  return fromDayNumber(day + (date1904 ? EPOCH_1904 : EPOCH_1900));
}

const MONTHS = new Map<string, number>([
  ["jan", 1],
  ["januar", 1],
  ["january", 1],
  ["jän", 1],
  ["jänner", 1],
  ["feb", 2],
  ["februar", 2],
  ["february", 2],
  ["mär", 3],
  ["märz", 3],
  ["maerz", 3],
  ["mrz", 3],
  ["mar", 3],
  ["march", 3],
  ["apr", 4],
  ["april", 4],
  ["mai", 5],
  ["may", 5],
  ["jun", 6],
  ["juni", 6],
  ["june", 6],
  ["jul", 7],
  ["juli", 7],
  ["july", 7],
  ["aug", 8],
  ["august", 8],
  ["sep", 9],
  ["sept", 9],
  ["september", 9],
  ["okt", 10],
  ["oct", 10],
  ["oktober", 10],
  ["october", 10],
  ["nov", 11],
  ["november", 11],
  ["dez", 12],
  ["dec", 12],
  ["dezember", 12],
  ["december", 12],
]);

const yearOf = (text: string): number => {
  const n = Number(text);
  if (text.length > 2) return n;
  return n < 70 ? 2000 + n : 1900 + n;
};

function dateOf(year: number, month: number, day: number): string | null {
  if (year < 1000 || year > 9999) return null;
  const text = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidDate(text) ? text : null;
}

export type TextDate =
  | { kind: "date"; date: string }
  /** Day and month both 12 or less in a format that reads either way: the order decides. */
  | { kind: "ambiguous"; dmy: string | null; mdy: string | null }
  | { kind: "invalid" };

/** An optional time after a date: ` 14:30`, `T14:30:00Z`, `, 2:30 PM`. */
const TIME = String.raw`(?:[ T,]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?|z|[+-]\d{2}:?\d{2})?)?`;
const ISO = new RegExp(
  String.raw`^(\d{4})[-./](\d{1,2})[-./](\d{1,2})${TIME}$`,
  "i",
);
const DOTTED = new RegExp(
  String.raw`^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{2}|\d{4})\.?${TIME}$`,
  "i",
);
const SLASHED = new RegExp(
  String.raw`^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})${TIME}$`,
  "i",
);
const DAY_MONTH_NAME = new RegExp(
  String.raw`^(\d{1,2})\.?\s*([a-zäöü]+)\.?,?\s*(\d{2}|\d{4})${TIME}$`,
  "i",
);
const MONTH_NAME_DAY = new RegExp(
  String.raw`^([a-zäöü]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})${TIME}$`,
  "i",
);
const COMPACT = /^(\d{4})(\d{2})(\d{2})$/;

/**
 * Reads a date written as text by explicit formats only: `2024-03-15` (and with a time), `2024/03/15`, `15.03.2024`,
 * `15.3.24`, `15/03/2024`, `03/15/2024`, `3/15/24`, `15-03-2024`, `15. März 2024`, `15 Mar 2024`, `March 15, 2024`,
 * `20240315`. Dots mean day first; slashes and dashes read both ways unless one part is above 12, and `order` decides
 * the rest. Two-digit years below 70 are 20xx.
 */
export function readTextDate(
  input: string,
  order: CostImportDateOrder | null,
): TextDate {
  const text = input.trim().toLowerCase();
  if (text.length > MAX_VALUE_CHARS) return { kind: "invalid" };
  let m = ISO.exec(text) ?? COMPACT.exec(text);
  if (m) {
    const date = dateOf(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { kind: "date", date } : { kind: "invalid" };
  }
  m = DOTTED.exec(text);
  if (m) {
    const date = dateOf(yearOf(m[3]!), Number(m[2]), Number(m[1]));
    return date ? { kind: "date", date } : { kind: "invalid" };
  }
  m = SLASHED.exec(text);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = yearOf(m[3]!);
    const dmy = dateOf(year, b, a);
    const mdy = dateOf(year, a, b);
    if (a > 12 || b > 12 || order === "dmy" || order === "mdy" || a === b) {
      const pick =
        a > 12
          ? dmy
          : b > 12
            ? mdy
            : a === b
              ? dmy
              : order === "mdy"
                ? mdy
                : dmy;
      return pick ? { kind: "date", date: pick } : { kind: "invalid" };
    }
    return { kind: "ambiguous", dmy, mdy };
  }
  m = DAY_MONTH_NAME.exec(text);
  const dayMonth = m ? MONTHS.get(m[2]!) : undefined;
  if (m && dayMonth !== undefined) {
    const date = dateOf(yearOf(m[3]!), dayMonth, Number(m[1]));
    return date ? { kind: "date", date } : { kind: "invalid" };
  }
  m = MONTH_NAME_DAY.exec(text);
  const monthDay = m ? MONTHS.get(m[1]!) : undefined;
  if (m && monthDay !== undefined) {
    const date = dateOf(Number(m[3]), monthDay, Number(m[2]));
    return date ? { kind: "date", date } : { kind: "invalid" };
  }
  return { kind: "invalid" };
}

/**
 * The order the slashed text dates of a column follow, from those that read one way only (a part above 12): null when
 * none decides or they disagree.
 */
export function columnDateOrder(
  texts: Iterable<string>,
): CostImportDateOrder | null {
  let dmy = 0;
  let mdy = 0;
  for (const raw of texts) {
    if (raw.length > MAX_VALUE_CHARS) continue;
    const m = SLASHED.exec(raw.trim().toLowerCase());
    if (!m) continue;
    if (Number(m[1]) > 12) dmy++;
    else if (Number(m[2]) > 12) mdy++;
  }
  if (dmy > 0 && mdy === 0) return "dmy";
  if (mdy > 0 && dmy === 0) return "mdy";
  return null;
}

export type DateValue =
  | { ok: true; date: string }
  | {
      ok: false;
      code: "invalid_date" | "date_ambiguous" | "date_out_of_range";
    };

/** The plausible dates of an import: from 1990 (the first year the cost reports take) to a year after today. */
export function plausibleDate(date: string, today: string): boolean {
  return date >= "1990-01-01" && date <= addDays(today, 366);
}

/**
 * A cell as a date: a serial the workbook formats as a date, a date cell, text by `readTextDate`, an 8-digit number
 * (`20240315`) or a bare serial number in the plausible range.
 */
export function dateOfCell(
  cell: Cell,
  ctx: { date1904: boolean; order: CostImportDateOrder | null; today: string },
): DateValue | null {
  if (cell === null) return null;
  let date: string | null = null;
  if (typeof cell === "object" && "serial" in cell) {
    date = serialToDate(cell.serial, ctx.date1904);
  } else if (typeof cell === "object" && "date" in cell) {
    date = isValidDate(cell.date) ? cell.date : null;
  } else if (typeof cell === "number") {
    const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(String(cell));
    date = compact
      ? dateOf(Number(compact[1]), Number(compact[2]), Number(compact[3]))
      : serialToDate(cell, ctx.date1904);
  } else if (typeof cell === "string") {
    const read = readTextDate(cell, ctx.order);
    if (read.kind === "ambiguous") return { ok: false, code: "date_ambiguous" };
    date = read.kind === "date" ? read.date : null;
  }
  if (date === null) return { ok: false, code: "invalid_date" };
  if (!plausibleDate(date, ctx.today)) {
    return { ok: false, code: "date_out_of_range" };
  }
  return { ok: true, date };
}

/** A cell as text: trimmed, numbers as plain decimals, dates as `YYYY-MM-DD`; null when empty. */
export function textOfCell(cell: Cell, date1904 = false): string | null {
  if (cell === null) return null;
  if (typeof cell === "string") {
    const text = cell.trim();
    return text === "" ? null : text;
  }
  if (typeof cell === "number") return plainDecimal(cell);
  if (typeof cell === "boolean") return cell ? "true" : "false";
  if ("serial" in cell)
    return serialToDate(cell.serial, date1904) ?? plainDecimal(cell.serial);
  if ("percent" in cell) return `${plainDecimal(cell.percent * 100)}%`;
  if ("date" in cell) return cell.date;
  return null;
}

const TRUE_WORDS = new Set(["true", "1", "ja", "yes", "wahr", "x", "y", "j"]);
const FALSE_WORDS = new Set(["false", "0", "nein", "no", "falsch", "n", "-"]);

/** A cell as a yes/no; undefined when it is neither. */
export function booleanOfCell(cell: Cell): boolean | null | undefined {
  if (cell === null) return null;
  if (typeof cell === "boolean") return cell;
  if (typeof cell === "number")
    return cell === 1 ? true : cell === 0 ? false : undefined;
  if (typeof cell !== "string") return undefined;
  const text = cell.trim().toLowerCase();
  if (TRUE_WORDS.has(text)) return true;
  if (FALSE_WORDS.has(text)) return false;
  return undefined;
}

/** Whether a cell holds anything at all (an error cell counts as a value). */
export const hasValue = (cell: Cell | undefined): boolean =>
  cell !== null && cell !== undefined;
