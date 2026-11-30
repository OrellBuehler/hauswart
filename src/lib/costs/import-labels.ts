import type {
  CostImportColumnKind,
  CostImportDateOrder,
  CostImportErrorCode,
  CostImportField,
  CostImportFormat,
  CostImportLayout,
  CostImportPersonMode,
  CostImportPersonRole,
  CostImportRowAction,
  CostImportRowCode,
  CostImportShareUnit,
  CostImportSkipReason,
} from "#lib/api/enums.ts";
import {
  COST_IMPORT_HEADER_SCAN_ROWS,
  COST_IMPORT_MAX_COLUMNS,
  COST_IMPORT_MAX_ENTRIES,
  COST_IMPORT_MAX_FILE_BYTES,
  COST_IMPORT_MAX_ROWS,
  type CostImportIssue,
} from "#lib/api/schemas/cost-import.ts";
import {
  COST_TAG_NAME_MAX,
  MAX_COST_TAGS,
  MAX_TAGS_PER_COST,
} from "#lib/api/schemas/cost-tags.ts";
import { COST_NOTES_MAX, COST_TITLE_MAX } from "#lib/api/schemas/costs.ts";
import { formatBytes } from "#lib/attachments/files.ts";
import { formatNumber } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";

/*
 * Every code of the import enums has a label here, kept in step by the `Record` types and by `import-labels.test.ts`,
 * which walks every value of each enum. The server's English `message` of a row is never shown while a code is known.
 */

export const importLayoutLabels: Record<CostImportLayout, () => string> = {
  hauswart_csv: () => m.costs_import_layout_hauswart_csv(),
  splid: () => m.costs_import_layout_splid(),
  splitwise: () => m.costs_import_layout_splitwise(),
  tricount: () => m.costs_import_layout_tricount(),
  generic: () => m.costs_import_layout_generic(),
};

export const importFormatLabels: Record<CostImportFormat, () => string> = {
  xlsx: () => m.costs_import_format_xlsx(),
  xls: () => m.costs_import_format_xls(),
  csv: () => m.costs_import_format_csv(),
};

export const importFieldLabels: Record<CostImportField, () => string> = {
  date: () => m.cost_date(),
  title: () => m.cost_title(),
  amount: () => m.cost_amount(),
  currency: () => m.cost_currency(),
  category: () => m.cost_category(),
  payee: () => m.cost_payee(),
  notes: () => m.cost_notes(),
  payer: () => m.cost_paid_by(),
  recipient: () => m.costs_import_field_recipient(),
  book: () => m.cost_book(),
  tags: () => m.cost_tags(),
  kind: () => m.costs_import_field_kind(),
  split: () => m.cost_split(),
  countsAsExpense: () => m.cost_counts_as_expense(),
  deductible: () => m.cost_deductible(),
  asset: () => m.cost_asset(),
  room: () => m.cost_room(),
  defect: () => m.cost_defect(),
  persons: () => m.costs_import_field_persons(),
};

export const importPersonModeLabels: Record<
  CostImportPersonMode,
  () => string
> = {
  none: () => m.costs_import_persons_none(),
  share: () => m.costs_import_persons_share(),
  paid_and_share: () => m.costs_import_persons_paid_and_share(),
  net: () => m.costs_import_persons_net(),
};

export const importShareUnitLabels: Record<CostImportShareUnit, () => string> =
  {
    amount: () => m.costs_import_unit_amount(),
    percent: () => m.costs_import_unit_percent(),
    weight: () => m.costs_import_unit_weight(),
  };

export const importRoleLabels: Record<CostImportPersonRole, () => string> = {
  share: () => m.costs_import_role_share(),
  paid: () => m.costs_import_role_paid(),
  net: () => m.costs_import_role_net(),
};

export const importDateOrderLabels: Record<CostImportDateOrder, () => string> =
  {
    dmy: () => m.costs_import_date_dmy(),
    mdy: () => m.costs_import_date_mdy(),
    ymd: () => m.costs_import_date_ymd(),
  };

export const importColumnKindLabels: Record<
  CostImportColumnKind,
  () => string
> = {
  empty: () => m.costs_import_kind_empty(),
  date: () => m.costs_import_kind_date(),
  number: () => m.costs_import_kind_number(),
  text: () => m.costs_import_kind_text(),
  mixed: () => m.costs_import_kind_mixed(),
};

export const importSkipReasonLabels: Record<
  CostImportSkipReason,
  () => string
> = {
  empty: () => m.costs_import_skip_empty(),
  footer: () => m.costs_import_skip_footer(),
  override: () => m.costs_import_skip_override(),
  invalid: () => m.costs_import_skip_invalid(),
  duplicate: () => m.costs_import_skip_duplicate(),
  already_imported: () => m.costs_import_skip_already_imported(),
  payments_skipped: () => m.costs_import_skip_payments(),
};

export const importRowActionLabels: Record<CostImportRowAction, () => string> =
  {
    entry: () => m.costs_import_action_entry(),
    payment: () => m.costs_import_action_payment(),
    skip: () => m.costs_import_action_skip(),
  };

export const importRowCodeLabels: Record<CostImportRowCode, () => string> = {
  missing_value: () => m.costs_import_row_missing_value(),
  invalid_date: () => m.costs_import_row_invalid_date(),
  date_ambiguous: () => m.costs_import_row_date_ambiguous(),
  date_out_of_range: () => m.costs_import_row_date_out_of_range(),
  invalid_amount: () => m.costs_import_row_invalid_amount(),
  zero_amount: () => m.costs_import_row_zero_amount(),
  amount_out_of_range: () => m.costs_import_row_amount_out_of_range(),
  invalid_currency: () => m.costs_import_row_invalid_currency(),
  invalid_value: () => m.costs_import_row_invalid_value(),
  unknown_book: () => m.costs_import_row_unknown_book(),
  book_archived: () => m.costs_import_row_book_archived(),
  unknown_person: () => m.costs_import_row_unknown_person(),
  non_member_value: () => m.costs_import_row_non_member_value(),
  invalid_share: () => m.costs_import_row_invalid_share(),
  no_share: () => m.costs_import_row_no_share(),
  shares_do_not_add_up: () => m.costs_import_row_shares_do_not_add_up(),
  paid_does_not_add_up: () => m.costs_import_row_paid_does_not_add_up(),
  payer_undetermined: () => m.costs_import_row_payer_undetermined(),
  payment_parties: () => m.costs_import_row_payment_parties(),
  too_many_tags: () =>
    m.costs_import_row_too_many_tags({ max: MAX_TAGS_PER_COST }),
  tag_invalid: () => m.costs_import_row_tag_invalid({ max: COST_TAG_NAME_MAX }),
  tag_limit: () => m.costs_import_row_tag_limit({ max: MAX_COST_TAGS }),
  imported_differently: () => m.costs_import_row_imported_differently(),
  title_from_payee: () => m.costs_import_row_title_from_payee(),
  title_truncated: () =>
    m.costs_import_row_title_truncated({ max: COST_TITLE_MAX }),
  payee_truncated: () => m.costs_import_row_payee_truncated(),
  notes_truncated: () =>
    m.costs_import_row_notes_truncated({ max: formatNumber(COST_NOTES_MAX) }),
  amount_rounded: () => m.costs_import_row_amount_rounded(),
  shares_as_weights: () => m.costs_import_row_shares_as_weights(),
  several_payers: () => m.costs_import_row_several_payers(),
  looks_like_payment: () => m.costs_import_row_looks_like_payment(),
  payer_missing: () => m.costs_import_row_payer_missing(),
  split_not_reproduced: () => m.costs_import_row_split_not_reproduced(),
  deductible_reset: () => m.costs_import_row_deductible_reset(),
  unknown_asset: () => m.costs_import_row_unknown_asset(),
  unknown_room: () => m.costs_import_row_unknown_room(),
  unknown_defect: () => m.costs_import_row_unknown_defect(),
  partial_duplicate: () => m.costs_import_row_partial_duplicate(),
};

/**
 * Whether a cell text is an amount that reads both ways: one `.` or `,` before exactly three digits (`1.234`), the rule of
 * `readAmountText` on the server. The server reports it as `invalid_amount` (or `invalid_share` in a person's column) like
 * any other unreadable amount, so the client recognises it from the value.
 */
export function readsBothWays(value: string | null | undefined): boolean {
  if (!value) return false;
  const match = /^(\d{1,3})[.,]\d{3}$/.exec(value.replace(/[^\d.,]/g, ""));
  return match !== null && match[1] !== "0";
}

/** The sentence for an error or warning of a row; an amount that reads both ways says how to settle it. */
export function rowIssueMessage(
  issue: Pick<CostImportIssue, "code" | "value">,
): string {
  if (
    (issue.code === "invalid_amount" || issue.code === "invalid_share") &&
    readsBothWays(issue.value)
  ) {
    return m.costs_import_row_amount_ambiguous();
  }
  return importRowCodeLabels[issue.code]();
}

type Details = Record<string, unknown>;

const numberIn = (details: Details, key: string): number | undefined => {
  const value = details[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
};

/** What `mapping_invalid` names (`details.field`, a path in the options), in words; undefined for a path it does not know. */
export function mappingFieldLabel(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  if (path.startsWith("mapping.persons")) return m.costs_import_field_persons();
  if (path.startsWith("defaults.bookId")) return m.cost_book();
  if (path.startsWith("defaults.paidByUserId")) return m.cost_paid_by();
  if (path.startsWith("defaults.category")) return m.cost_category();
  if (path.startsWith("defaults.currency")) return m.cost_currency();
  if (path.startsWith("defaults.splitMode")) return m.cost_split();
  if (path.startsWith("personMap")) return m.costs_import_unmatched_people();
  if (path.startsWith("bookMap")) return m.costs_import_unmatched_books();
  if (path.startsWith("categoryMap")) {
    return m.costs_import_unmatched_categories();
  }
  return undefined;
}

/**
 * What `too_large` names in `details.limit`. The API has no enum for it yet (the values live in the server's throws and the
 * registry's description), so the list is kept here, and `import-labels.test.ts` reads the server's `too_large` throws and
 * fails on a limit without a wording.
 */
export const COST_IMPORT_TOO_LARGE_LIMITS = [
  "file",
  "entries",
  "unzipped",
  "sheets",
  "cells",
  "strings",
  "styles",
  "memory",
  "costs",
] as const;
export type CostImportTooLargeLimit =
  (typeof COST_IMPORT_TOO_LARGE_LIMITS)[number];

/** `too_large` by its limit, each saying what to do; the file size when the limit is missing or unknown. */
export const importTooLargeMessages: Record<
  CostImportTooLargeLimit,
  (details: Details) => string
> = {
  file: () =>
    m.costs_import_error_too_large_file({
      max: formatBytes(COST_IMPORT_MAX_FILE_BYTES),
    }),
  entries: () => m.costs_import_error_too_large_entries(),
  unzipped: () => m.costs_import_error_too_large_unzipped(),
  sheets: () => m.costs_import_error_too_large_sheets(),
  cells: () => m.costs_import_error_too_large_cells(),
  strings: () => m.costs_import_error_too_large_strings(),
  styles: () => m.costs_import_error_too_large_styles(),
  memory: () => m.costs_import_error_too_large_memory(),
  costs: (details) => {
    const max = formatNumber(
      numberIn(details, "max") ?? COST_IMPORT_MAX_ENTRIES,
    );
    const entries = numberIn(details, "entries");
    return entries === undefined
      ? m.costs_import_error_too_large_costs_plain({ max })
      : m.costs_import_error_too_large_costs({
          max,
          entries: formatNumber(entries),
        });
  },
};

const isTooLargeLimit = (value: unknown): value is CostImportTooLargeLimit =>
  (COST_IMPORT_TOO_LARGE_LIMITS as readonly unknown[]).includes(value);

/** The refusal of a file or a request in words, with what `details` says (the limit, the field, how many rows ...). */
export const importErrorMessages: Record<
  CostImportErrorCode,
  (details: Details) => string
> = {
  empty: () => m.costs_import_error_empty(),
  too_large: (details) =>
    importTooLargeMessages[
      isTooLargeLimit(details.limit) ? details.limit : "file"
    ](details),
  unsupported_type: () => m.costs_import_error_unsupported_type(),
  encrypted: () => m.costs_import_error_encrypted(),
  unreadable: () => m.costs_import_error_unreadable(),
  timeout: () => m.costs_import_error_timeout(),
  busy: () => m.costs_import_error_busy(),
  too_many_rows: (details) =>
    m.costs_import_error_too_many_rows({
      max: formatNumber(numberIn(details, "limit") ?? COST_IMPORT_MAX_ROWS),
    }),
  too_many_columns: (details) =>
    m.costs_import_error_too_many_columns({
      max: formatNumber(numberIn(details, "limit") ?? COST_IMPORT_MAX_COLUMNS),
    }),
  no_header_row: () =>
    m.costs_import_error_no_header_row({ rows: COST_IMPORT_HEADER_SCAN_ROWS }),
  unknown_sheet: () => m.costs_import_error_unknown_sheet(),
  mapping_invalid: (details) => {
    const field = mappingFieldLabel(details.field);
    return field
      ? m.costs_import_error_mapping_invalid({ field })
      : m.costs_import_error_mapping_invalid_plain();
  },
  invalid_rows: (details) =>
    m.costs_import_error_invalid_rows({
      count: numberIn(details, "invalid") ?? 1,
    }),
};
