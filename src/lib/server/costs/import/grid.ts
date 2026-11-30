import type { CostImportFormat } from "../../../api/enums";

/**
 * One cell as the parser hands it over. Text is a string, a plain number a number; a number the workbook formats
 * as a date stays the serial it is (`serial`, converted with integer day math later, never through a `Date`), a number
 * formatted as a percentage keeps its stored value (`percent`: 0.5 for 50 %). `date` is a date cell some writers store as
 * an ISO date (read in UTC). Formulas are never evaluated: a formula cell is its cached value. `error` is `#N/A` & co.
 */
export type Cell =
  | null
  | string
  | number
  | boolean
  | { serial: number }
  | { percent: number }
  | { error: true };

/** A row that holds at least one value: its 0-based index in the sheet and its cells from column A on. */
export interface GridRow {
  r: number;
  cells: Cell[];
  /** The row is hidden in the workbook (hidden by hand or filtered out): xlsx only, a legacy workbook does not say. */
  hidden?: true;
}

export interface SheetInfo {
  name: string;
  hidden: boolean;
  /** Rows that hold a value. */
  rows: number;
}

/** What the parser answers for a file: the sheets, and the rows of the one that was read. */
export interface ParsedFile {
  format: CostImportFormat;
  sheets: SheetInfo[];
  sheet: string;
  /** Rows with values, in sheet order. */
  rows: GridRow[];
  date1904: boolean;
  /** The separator of a CSV file. */
  delimiter: string | null;
}

export interface ParseJob {
  bytes: Uint8Array;
  sheet?: string;
}

/**
 * A cell on the wire between the parser process and the server: text as `[index]` into a table of distinct strings (a
 * workbook that repeats one long string in every cell sends it once), the tagged cells as one-letter objects.
 */
export type WireCell =
  null | number | boolean | [number] | { d: number } | { p: number } | { e: 1 };

export interface WireFile {
  format: CostImportFormat;
  sheets: SheetInfo[];
  sheet: string;
  date1904: boolean;
  delimiter: string | null;
  strings: string[];
  /** `[index, cells]`, or `[index, cells, 1]` for a hidden row. */
  rows: ([number, WireCell[]] | [number, WireCell[], 1])[];
}

export type ParseJobResult =
  | { ok: true; result: WireFile }
  | {
      ok: false;
      code: string;
      details?: Record<string, unknown>;
      /** The name of an unexpected error (never its message: it could quote the file), for the runner to log. */
      failure?: string;
    };

export function encodeParsed(file: ParsedFile): WireFile {
  const index = new Map<string, number>();
  const strings: string[] = [];
  const cellOf = (cell: Cell): WireCell => {
    if (
      cell === null ||
      typeof cell === "number" ||
      typeof cell === "boolean"
    ) {
      return cell;
    }
    if (typeof cell === "string") {
      let at = index.get(cell);
      if (at === undefined) {
        at = strings.length;
        strings.push(cell);
        index.set(cell, at);
      }
      return [at];
    }
    if ("serial" in cell) return { d: cell.serial };
    if ("percent" in cell) return { p: cell.percent };
    return { e: 1 };
  };
  return {
    format: file.format,
    sheets: file.sheets,
    sheet: file.sheet,
    date1904: file.date1904,
    delimiter: file.delimiter,
    strings,
    rows: file.rows.map((row) =>
      row.hidden
        ? [row.r, row.cells.map(cellOf), 1]
        : [row.r, row.cells.map(cellOf)],
    ),
  };
}

export function decodeParsed(wire: WireFile): ParsedFile {
  const cellOf = (cell: WireCell): Cell => {
    if (
      cell === null ||
      typeof cell === "number" ||
      typeof cell === "boolean"
    ) {
      return cell;
    }
    if (Array.isArray(cell)) return wire.strings[cell[0]] ?? null;
    if ("d" in cell) return { serial: cell.d };
    if ("p" in cell) return { percent: cell.p };
    return { error: true };
  };
  return {
    format: wire.format,
    sheets: wire.sheets,
    sheet: wire.sheet,
    date1904: wire.date1904,
    delimiter: wire.delimiter,
    rows: wire.rows.map(([r, cells, hidden]) =>
      hidden === 1
        ? { r, cells: cells.map(cellOf), hidden: true as const }
        : { r, cells: cells.map(cellOf) },
    ),
  };
}
