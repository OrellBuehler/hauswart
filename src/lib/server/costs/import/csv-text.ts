import { CostImportError } from "./errors";
import type { Cell, GridRow } from "./grid";
import { IMPORT_LIMITS } from "./limits";

/**
 * Text as a CSV file holds it: UTF-8 (with or without byte order mark), UTF-16 with a byte order mark (Excel's "Unicode
 * text"), else Windows-1252 (Excel's plain CSV on Windows). Binary data, HTML, XML (also SpreadsheetML 2003), RTF and
 * "single file web pages" saved as .xls are refused: they are not read as text, and never handed to another reader.
 */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = new TextDecoder("utf-8").decode(bytes.subarray(3));
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      text = new TextDecoder("windows-1252").decode(bytes);
    }
  }
  if (text.includes("\u0000")) throw new CostImportError("unsupported_type");
  const head = text.slice(0, 64).trimStart().toLowerCase();
  if (
    head.startsWith("<") ||
    head.startsWith("{\\rtf") ||
    head.startsWith("%pdf") ||
    head.startsWith("mime-version:")
  ) {
    throw new CostImportError("unsupported_type");
  }
  return text;
}

const DELIMITERS = [";", ",", "\t", "|"] as const;

/** The separator that splits the first lines most evenly into more than one field (quotes respected). */
export function detectDelimiter(text: string): string {
  const lines: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < text.length && lines.length < 30; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === "\n" || ch === "\r")) {
      if (current.trim() !== "") lines.push(current);
      current = "";
    } else if (!quoted) current += ch;
  }
  if (current.trim() !== "" && lines.length < 30) lines.push(current);
  let best: string = DELIMITERS[0];
  let bestScore = -1;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const frequency = new Map<number, number>();
    for (const c of counts)
      if (c > 0) frequency.set(c, (frequency.get(c) ?? 0) + 1);
    let score = 0;
    for (const [fields, lineCount] of frequency) {
      score = Math.max(score, lineCount * 1000 + fields);
    }
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** The apostrophe a CSV writer puts before text a spreadsheet would read as a formula (the hauswart export does). */
const FORMULA_GUARD = /^'[=+\-@\t\r]/;

function cellOf(raw: string, wasQuoted: boolean): Cell {
  const text = wasQuoted ? raw : raw.trim();
  if (text.trim() === "") return null;
  const unguarded = FORMULA_GUARD.test(text) ? text.slice(1) : text;
  return unguarded.slice(0, IMPORT_LIMITS.cellChars);
}

/**
 * Reads CSV text into the rows that hold a value. RFC 4180 quoting (doubled quotes, separators and line breaks inside
 * quotes), CRLF, LF or CR line ends, an Excel `sep=` first line. More rows than a sheet may have, or a value beyond the
 * last column, are refused, never cut off.
 */
/** The one sheet of a CSV file. */
export const CSV_SHEET = "csv";

/** The sheet list a refusal of a CSV file names (the rows with a value read before it). */
const csvSheets = (rows: number) => ({
  sheets: [{ name: CSV_SHEET, hidden: false, rows }],
  sheet: CSV_SHEET,
});

export function parseCsv(text: string): {
  rows: GridRow[];
  delimiter: string;
} {
  let body = text;
  let delimiter: string;
  const sep = /^sep=(.)\r?\n/i.exec(body);
  if (sep) {
    delimiter = sep[1]!;
    body = body.slice(sep[0].length);
  } else {
    delimiter = detectDelimiter(body);
  }
  const rows: GridRow[] = [];
  let r = 0;
  let cells: Cell[] = [];
  let field = "";
  /** Whether the field holds anything but white space yet: a quote opens a quoted field only before that. */
  let fieldHasText = false;
  let quoted = false;
  let wasQuoted = false;
  let hasValue = false;
  const endField = () => {
    const cell = cellOf(field, wasQuoted);
    if (cell !== null) {
      if (cells.length >= IMPORT_LIMITS.columns) {
        throw new CostImportError("too_many_columns", {
          limit: IMPORT_LIMITS.columns,
          row: r + 1,
          ...csvSheets(rows.length + 1),
        });
      }
      hasValue = true;
    }
    if (cells.length < IMPORT_LIMITS.columns) cells.push(cell);
    field = "";
    fieldHasText = false;
    wasQuoted = false;
  };
  const endRow = () => {
    endField();
    if (hasValue) {
      while (cells.length > 0 && cells[cells.length - 1] === null) cells.pop();
      rows.push({ r, cells });
      if (rows.length > IMPORT_LIMITS.sheetRows) {
        throw new CostImportError("too_many_rows", {
          limit: IMPORT_LIMITS.rows,
          ...csvSheets(rows.length),
        });
      }
    }
    cells = [];
    hasValue = false;
    r++;
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && !fieldHasText) {
      quoted = true;
      wasQuoted = true;
      fieldHasText = true;
      field = "";
    } else if (ch === delimiter) {
      endField();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      endRow();
    } else {
      field += ch;
      if (!fieldHasText && ch.trim() !== "") fieldHasText = true;
    }
  }
  if (field !== "" || cells.length > 0 || quoted) endRow();
  return { rows, delimiter };
}
