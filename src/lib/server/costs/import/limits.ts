import {
  COST_IMPORT_MAX_COLUMNS,
  COST_IMPORT_MAX_FILE_BYTES,
  COST_IMPORT_MAX_HEADER_ROW,
  COST_IMPORT_MAX_ROWS,
} from "../../../api/schemas/cost-import-limits";

/**
 * What the importer allows a file before and while it is read. Memory is bounded by these checks (the worker cannot be
 * given a memory limit under Bun), time by the worker's timeout.
 */
export const IMPORT_LIMITS = {
  fileBytes: COST_IMPORT_MAX_FILE_BYTES,
  /** Entries of an xlsx archive, read or dropped. */
  zipEntries: 500,
  /** Declared unpacked size of one part that is read, and of all of them together. */
  zipEntryBytes: 24 * 1024 * 1024,
  zipTotalBytes: 32 * 1024 * 1024,
  rows: COST_IMPORT_MAX_ROWS,
  /** Rows with values a sheet may have at all: the data rows plus whatever may stand above the header. */
  sheetRows: COST_IMPORT_MAX_ROWS + COST_IMPORT_MAX_HEADER_ROW,
  columns: COST_IMPORT_MAX_COLUMNS,
  /** Characters a text cell keeps (a title has 200, notes 4000). */
  cellChars: 8000,
  timeoutMs: 5000,
} as const;
