import {
  COST_IMPORT_MAX_COLUMNS,
  COST_IMPORT_MAX_FILE_BYTES,
  COST_IMPORT_MAX_HEADER_ROW,
  COST_IMPORT_MAX_ROWS,
} from "../../../api/schemas/cost-import-limits";

/**
 * What the importer allows a file before and while it is read. The checks keep legitimate files well within the parser
 * process's budget; the process's watchdog (memory) and timeout bound everything else.
 */
export const IMPORT_LIMITS = {
  fileBytes: COST_IMPORT_MAX_FILE_BYTES,
  /** Entries of an xlsx archive, read or not. */
  zipEntries: 500,
  /** Declared unpacked size of a worksheet or the shared strings, and of every part read together. */
  partBytes: 16 * 1024 * 1024,
  unzippedBytes: 20 * 1024 * 1024,
  /** Declared unpacked size of the workbook, its relationships and the styles. */
  smallPartBytes: 4 * 1024 * 1024,
  /** Worksheets of a workbook, cells of all of them together, shared strings, number and cell formats. */
  sheets: 50,
  cells: 450_000,
  strings: 100_000,
  numberFormats: 1000,
  cellFormats: 65_536,
  rows: COST_IMPORT_MAX_ROWS,
  /** Rows with values a sheet may have at all: the data rows plus whatever may stand above the header. */
  sheetRows: COST_IMPORT_MAX_ROWS + COST_IMPORT_MAX_HEADER_ROW,
  columns: COST_IMPORT_MAX_COLUMNS,
  /** Characters a text cell keeps: the longest field takes 4000 (notes), so nothing longer is ever handed on. */
  cellChars: 4000,
  timeoutMs: 5000,
  /** Resident memory of the parser process (Linux), beyond which it is killed: `too_large`, `details.limit` `memory`. */
  parserRssBytes: 512 * 1024 * 1024,
  /** The parser's answer (JSON) the server reads at most. */
  outputBytes: 64 * 1024 * 1024,
} as const;
