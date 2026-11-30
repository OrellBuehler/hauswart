import type { CostImportFormat } from "../../../api/enums";

/**
 * One cell as the parse worker hands it over. Text is a string, a plain number a number; a number the workbook formats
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
  | { date: string }
  | { error: true };

/** A row that holds at least one value: its 0-based index in the sheet and its cells from column A on. */
export interface GridRow {
  r: number;
  cells: Cell[];
}

export interface SheetInfo {
  name: string;
  hidden: boolean;
  /** Rows that hold a value. */
  rows: number;
}

/** What the worker answers for a file: the sheets, and the rows of the one that was read. */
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

export type ParseJobResult =
  | { ok: true; result: ParsedFile }
  | { ok: false; code: string; details?: Record<string, unknown> };
