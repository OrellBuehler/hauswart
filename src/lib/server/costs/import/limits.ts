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
  /**
   * Characters of XML the rebuilt xlsx may hold across its parts (`unzipped` beyond): what is read is capped by its
   * declared size, and this caps what is written from it (the largest legitimate workbook writes 21 million).
   */
  writtenChars: 24 * 1024 * 1024,
  timeoutMs: 5000,
  /** Resident memory of the parser process (Linux), beyond which it is killed: `too_large`, `details.limit` `memory`. */
  parserRssBytes: 512 * 1024 * 1024,
  /**
   * The kernel's limits on the parser (`ulimit -d`, `ulimit -t`), which need no thread at all: the last bound. Below about
   * 2.5 GiB of data segment JavaScriptCore (Bun 1.4.2) collects garbage without pause: the largest legitimate workbook
   * took 14 s instead of 1.45 s at 768 MiB to 2 GiB, so the memory budget proper is the parser's own watchdog.
   */
  parserDataBytes: 3 * 1024 * 1024 * 1024,
  parserCpuSeconds: 10,
  /**
   * The parser's answer (JSON) the server reads at most (`too_large` `memory` beyond): the largest legitimate workbook
   * answers 9.8 MB, a sheet of distinct text filling the caps about 20.
   */
  outputBytes: 24 * 1024 * 1024,
} as const;
