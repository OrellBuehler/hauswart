import * as XLSX from "xlsx";
import { CostImportError } from "./errors";
import type { Cell, GridRow, ParsedFile, SheetInfo } from "./grid";
import { IMPORT_LIMITS } from "./limits";

/**
 * How SheetJS reads an upload: dense rows, no declared dimension (a sheet that claims `A1:XFD1048576` costs nothing),
 * cached values only (formulas are never evaluated or even read), number formats kept to tell dates and percentages,
 * dates as the serials they are (SheetJS would convert them through the server's time zone and ignore the 1904 flag), and
 * nothing else: no styles, stubs, macros, files or guesses at other formats. Only workbooks the container check passed
 * reach this.
 */
const READ_OPTIONS = {
  type: "array",
  dense: true,
  nodim: true,
  cellFormula: false,
  cellHTML: false,
  cellText: false,
  cellNF: true,
  cellDates: false,
  cellStyles: false,
  sheetStubs: false,
  bookVBA: false,
  bookFiles: false,
  bookDeps: false,
  PRN: false,
  WTF: false,
} as const;

type SheetCell = { t?: string; v?: unknown; z?: unknown };

const dateFormats = new Map<string, boolean>();
function isDateFormat(format: string): boolean {
  const known = dateFormats.get(format);
  if (known !== undefined) return known;
  const isDate = format !== "General" && Boolean(XLSX.SSF.is_date(format));
  dateFormats.set(format, isDate);
  return isDate;
}

function cellOf(raw: SheetCell | undefined): Cell {
  if (!raw) return null;
  switch (raw.t) {
    case "s": {
      const text = typeof raw.v === "string" ? raw.v : String(raw.v ?? "");
      return text.trim() === "" ? null : text.slice(0, IMPORT_LIMITS.cellChars);
    }
    case "n": {
      const v = raw.v;
      if (typeof v !== "number" || !Number.isFinite(v)) return { error: true };
      const format = typeof raw.z === "string" ? raw.z : "General";
      if (isDateFormat(format)) return { serial: v };
      if (format.includes("%")) return { percent: v };
      return v;
    }
    case "b":
      return raw.v === true;
    case "e":
      return { error: true };
    default:
      return null;
  }
}

type DenseRows = (SheetCell[] | undefined)[];

const rowsOf = (sheet: XLSX.WorkSheet | undefined): DenseRows =>
  ((sheet as { "!data"?: DenseRows } | undefined)?.["!data"] ??
    []) as DenseRows;

const isValue = (cell: SheetCell | undefined) => cellOf(cell) !== null;

/** How many rows of a sheet hold a value, without converting or keeping them. */
function countRows(rows: DenseRows): number {
  let n = 0;
  for (const row of rows) {
    if (!row) continue;
    const width = Math.min(row.length, IMPORT_LIMITS.columns * 4);
    for (let c = 0; c < width; c++) {
      if (isValue(row[c])) {
        n++;
        break;
      }
    }
  }
  return n;
}

/** The rows of the sheet that is read: converted cells, at most `sheetRows` rows with a value and `columns` columns. */
function extractRows(rows: DenseRows): GridRow[] {
  const out: GridRow[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let c = IMPORT_LIMITS.columns; c < row.length; c++) {
      if (isValue(row[c])) {
        throw new CostImportError("too_many_columns", {
          limit: IMPORT_LIMITS.columns,
          row: r + 1,
        });
      }
    }
    const cells: Cell[] = [];
    let last = -1;
    const width = Math.min(row.length, IMPORT_LIMITS.columns);
    for (let c = 0; c < width; c++) {
      const cell = cellOf(row[c]);
      cells.push(cell);
      if (cell !== null) last = c;
    }
    if (last < 0) continue;
    cells.length = last + 1;
    out.push({ r, cells });
    if (out.length > IMPORT_LIMITS.sheetRows) {
      throw new CostImportError("too_many_rows", { limit: IMPORT_LIMITS.rows });
    }
  }
  return out;
}

function readOrRefuse(bytes: Uint8Array): XLSX.WorkBook {
  try {
    return XLSX.read(bytes, READ_OPTIONS);
  } catch (err) {
    // SheetJS throws Error objects and, in places, plain strings.
    const message =
      err instanceof Error ? err.message : typeof err === "string" ? err : null;
    if (message === null) throw err;
    if (/password|encrypt/i.test(message)) {
      throw new CostImportError("encrypted");
    }
    throw new CostImportError("unreadable");
  }
}

/** The sheet a request names (exactly, else without regard to case), or the first visible one that holds a value. */
function chooseSheet(
  sheets: SheetInfo[],
  wanted: string | undefined,
): SheetInfo {
  if (wanted !== undefined) {
    const hit =
      sheets.find((s) => s.name === wanted) ??
      sheets.find(
        (s) => s.name.trim().toLowerCase() === wanted.trim().toLowerCase(),
      );
    if (!hit) {
      throw new CostImportError("unknown_sheet", {
        sheets: sheets.map((s) => s.name),
      });
    }
    return hit;
  }
  const first =
    sheets.find((s) => !s.hidden && s.rows > 0) ??
    sheets.find((s) => !s.hidden) ??
    sheets[0];
  if (!first) throw new CostImportError("unreadable");
  return first;
}

/**
 * Reads a workbook that passed the container checks: its sheets, and the rows of the one asked for. For an xlsx the sheets
 * are named by the rebuilt package (`s1`, `s2`, ...) and `names` gives their real names and hidden state in order; a
 * legacy workbook names its own.
 */
export function readWorkbook(
  bytes: Uint8Array,
  format: "xlsx" | "xls",
  wanted?: string,
  names?: readonly { name: string; hidden: boolean; hiddenRows?: number[] }[],
): ParsedFile {
  const wb = readOrRefuse(bytes);
  const meta = wb.Workbook?.Sheets ?? [];
  if (names && names.length !== wb.SheetNames.length) {
    throw new CostImportError("unreadable");
  }
  const sheets: SheetInfo[] = wb.SheetNames.map((name, i) => ({
    name: names ? names[i]!.name : name,
    hidden: names ? names[i]!.hidden : Boolean(meta[i]?.Hidden),
    rows: countRows(rowsOf(wb.Sheets[name])),
  }));
  const chosen = chooseSheet(sheets, wanted);
  const index = sheets.indexOf(chosen);
  let rows: GridRow[];
  try {
    rows = extractRows(rowsOf(wb.Sheets[wb.SheetNames[index]!]));
    const hidden = new Set(names?.[index]?.hiddenRows ?? []);
    if (hidden.size > 0) {
      for (const row of rows) if (hidden.has(row.r + 1)) row.hidden = true;
    }
  } catch (err) {
    // A sheet over a cap: name the others, so another one can be picked.
    if (
      err instanceof CostImportError &&
      (err.code === "too_many_rows" || err.code === "too_many_columns")
    ) {
      throw new CostImportError(err.code, {
        ...err.details,
        sheets,
        sheet: chosen.name,
      });
    }
    throw err;
  }
  return {
    format,
    sheets,
    sheet: chosen.name,
    rows,
    date1904: Boolean(wb.Workbook?.WBProps?.date1904),
    delimiter: null,
  };
}
