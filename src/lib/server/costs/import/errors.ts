import type {
  CostImportErrorCode,
  CostImportTooLargeLimit,
} from "../../../api/enums";

/*
 * Imports stay relative here and in every module the parser process loads: it is bundled on its own for the production
 * build (scripts/build-import-parser.ts), outside the SvelteKit module graph.
 */

/** The details of a refusal: `too_large` always names one of `COST_IMPORT_TOO_LARGE_LIMITS`. */
export type CostImportErrorDetails<C extends CostImportErrorCode> =
  C extends "too_large"
    ? { limit: CostImportTooLargeLimit } & Record<string, unknown>
    : Record<string, unknown>;

/** Why a file or an import request was refused; `bind` turns it into a 400/413/415/503 with `details.code`. */
export class CostImportError<
  C extends CostImportErrorCode = CostImportErrorCode,
> extends Error {
  readonly details: Record<string, unknown>;

  constructor(
    readonly code: C,
    ...[details, message]: C extends "too_large"
      ? [details: CostImportErrorDetails<C>, message?: string]
      : [details?: Record<string, unknown>, message?: string]
  ) {
    super(message ?? COST_IMPORT_ERROR_MESSAGES[code]);
    this.details = details ?? {};
    this.name = "CostImportError";
  }
}

export const COST_IMPORT_ERROR_MESSAGES: Record<CostImportErrorCode, string> = {
  empty: "The file is empty",
  too_large: "The file is too large",
  unsupported_type:
    "This file type is not supported; send an Excel workbook (.xlsx, .xls) or a CSV file",
  encrypted: "The workbook is protected by a password; save it without one",
  unreadable: "The file is damaged or cannot be read",
  timeout: "Reading the file took too long",
  busy: "The importer is busy, try again in a moment",
  too_many_rows: "The sheet has too many rows",
  too_many_columns: "The sheet has values in too many columns",
  no_header_row: "No header row was found; name the header row",
  unknown_sheet: "The workbook has no sheet of that name",
  mapping_invalid: "The mapping is not valid",
  invalid_rows: "Some rows have errors; fix them or skip the invalid rows",
};

/** The HTTP status of each refusal (400 unless said otherwise). */
export const COST_IMPORT_ERROR_STATUS: Partial<
  Record<CostImportErrorCode, number>
> = {
  too_large: 413,
  unsupported_type: 415,
  busy: 503,
};
