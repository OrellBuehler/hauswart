/*
 * The limits of `POST /costs/import`, without any import of their own: the parse worker reads them too, and it is
 * bundled on its own.
 */

/** Largest file `POST /costs/import` reads. */
export const COST_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Longest `options` text (JSON) of the request. */
export const COST_IMPORT_MAX_OPTIONS_CHARS = 512 * 1024;
/** Request body limit: the file, the options and the multipart envelope. */
export const COST_IMPORT_MAX_REQUEST_BYTES =
  COST_IMPORT_MAX_FILE_BYTES + COST_IMPORT_MAX_OPTIONS_CHARS + 64 * 1024;
/** Most data rows a sheet may have below its header; one more is refused (`too_many_rows`), never cut. */
export const COST_IMPORT_MAX_ROWS = 5_000;
/**
 * Most cost entries one import books (several payers make one row several entries); more is `too_large`, `details.limit`
 * `costs`, with `details.max` the cap that applied. A large household has a lower cap: see `COST_IMPORT_MAX_SHARES`.
 */
export const COST_IMPORT_MAX_ENTRIES = 15_000;
/**
 * Most shares one import may book, an entry counting once for every member who could bear it: booking time grows with the
 * share rows, so the cap on entries is `min(COST_IMPORT_MAX_ENTRIES, floor(COST_IMPORT_MAX_SHARES / members))` (15'000 up
 * to 6 members, 5000 with 20).
 */
export const COST_IMPORT_MAX_SHARES = 100_000;
/** Most columns a sheet may use; a value further right is refused (`too_many_columns`). */
export const COST_IMPORT_MAX_COLUMNS = 64;
/** How far down the header row is looked for when the request names none. */
export const COST_IMPORT_HEADER_SCAN_ROWS = 20;
/** Lowest row the request may name as the header row. */
export const COST_IMPORT_MAX_HEADER_ROW = 1000;
/** Most rows of `rows` (`preview.limit`). */
export const COST_IMPORT_MAX_PREVIEW_ROWS = 500;
export const COST_IMPORT_DEFAULT_PREVIEW_ROWS = 100;
/** Most rows of `issues`; `issuesTruncated` says when there were more. */
export const COST_IMPORT_MAX_ISSUES = 500;
/** How many sample values each column shows. */
export const COST_IMPORT_SAMPLES = 3;
/** Most distinct texts each list of `unmatched` names. */
export const COST_IMPORT_MAX_UNMATCHED = 200;
