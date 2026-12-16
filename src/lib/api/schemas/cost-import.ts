import { z } from "zod";
import {
  COST_BOOK_SPLIT_MODES,
  COST_IMPORT_COLUMN_KINDS,
  COST_IMPORT_DATE_ORDERS,
  COST_IMPORT_FIELDS,
  COST_IMPORT_FORMATS,
  COST_IMPORT_LAYOUTS,
  COST_IMPORT_PERSON_MODES,
  COST_IMPORT_PERSON_ROLES,
  COST_IMPORT_ROW_ACTIONS,
  COST_IMPORT_ROW_CODES,
  COST_IMPORT_SHARE_UNITS,
  COST_IMPORT_SKIP_REASONS,
  COST_SPLIT_MODES,
} from "../enums";
import { dateSchema, idSchema } from "./common";
import {
  costCategorySchema,
  costDeductibleSchema,
  costSplitModeSchema,
} from "./costs";
import { currencySchema } from "./household";
import {
  COST_IMPORT_DEFAULT_PREVIEW_ROWS,
  COST_IMPORT_MAX_COLUMNS,
  COST_IMPORT_MAX_HEADER_ROW,
  COST_IMPORT_MAX_OPTIONS_CHARS,
  COST_IMPORT_MAX_PREVIEW_ROWS,
  COST_IMPORT_MAX_ROWS,
} from "./cost-import-limits";

export * from "./cost-import-limits";

const columnIndex = z
  .number()
  .int()
  .min(0)
  .max(COST_IMPORT_MAX_COLUMNS - 1);
/** Left out: the server's proposal; null: no column. */
const columnChoice = columnIndex.nullable().optional();

/**
 * Which column (0-based index, `A` = 0) holds which field. A field left out takes the column the server proposes, null
 * says that no column holds it (its default applies).
 */
export const costImportColumnsInputSchema = z.strictObject({
  date: columnChoice,
  /** When the row was made (Splid's "Created On"): the date of a row whose date column is empty. */
  createdOn: columnChoice,
  title: columnChoice,
  amount: columnChoice,
  currency: columnChoice,
  category: columnChoice,
  payee: columnChoice,
  notes: columnChoice,
  /** Who paid: a household member's display name or user name (`personMap` for other texts). */
  payer: columnChoice,
  /** Who received a payment between two people (a payment row without per-person columns needs it). */
  recipient: columnChoice,
  /** The cost book by name or slug (`bookMap` for other texts). */
  book: columnChoice,
  /** Tag names separated by commas; unknown ones are created when booking. */
  tags: columnChoice,
  /** Says whether a row is a payment between two people (`Zahlung`, `Payment`, `Transfer`, ...). */
  kind: columnChoice,
  /** The split mode (`ownership`, `equal`, `none`), as the hauswart CSV has it. */
  split: columnChoice,
  countsAsExpense: columnChoice,
  deductible: columnChoice,
  /** Device, room and defect by name (a defect as `#<number>`), as the hauswart CSV has them. */
  asset: columnChoice,
  room: columnChoice,
  defect: columnChoice,
});
export type CostImportColumnsInput = z.output<
  typeof costImportColumnsInputSchema
>;

export const costImportPersonColumnSchema = z.strictObject({
  column: columnIndex,
  role: z.enum(COST_IMPORT_PERSON_ROLES),
  /** The household member the column belongs to; null for somebody who is not one (a value there is a row error). */
  userId: idSchema.nullable(),
});

/**
 * How the columns that belong to people are read (see `COST_IMPORT_PERSON_MODES`). `share` takes one `share` column per
 * person, `paid_and_share` a `paid` and a `share` column per person, `net` one `net` column per person; `none` none.
 * `shareUnit` says what a share column holds (`amount` by default).
 */
export const costImportPersonsInputSchema = z.strictObject({
  mode: z.enum(COST_IMPORT_PERSON_MODES),
  shareUnit: z.enum(COST_IMPORT_SHARE_UNITS).default("amount"),
  columns: z
    .array(costImportPersonColumnSchema)
    .max(COST_IMPORT_MAX_COLUMNS)
    .default([]),
});

/**
 * The mapping of the sheet's columns. Every part that is left out is proposed by the server; `persons` replaces the
 * proposed one as a whole. `dateOrder` decides text dates that read both ways (03/04/2024) and `decimalSeparator` text
 * amounts that do (1.234 or 1,234); neither is needed when the column itself decides it.
 */
export const costImportMappingInputSchema = z.strictObject({
  columns: costImportColumnsInputSchema.optional(),
  persons: costImportPersonsInputSchema.optional(),
  dateOrder: z.enum(COST_IMPORT_DATE_ORDERS).optional(),
  decimalSeparator: z.enum([".", ","]).optional(),
});

/** What a row gets where no column says it. */
export const costImportDefaultsInputSchema = z.strictObject({
  /** An open book; else the default book. */
  bookId: idSchema.optional(),
  /** The payer of rows without one; null leaves them without (left out: nobody either). */
  paidByUserId: idSchema.nullable().optional(),
  /** The category of rows whose category text matched nothing (and of rows without one); `other` when left out. */
  category: costCategorySchema.optional(),
  /** The currency of rows without one; the household's when left out. */
  currency: currencySchema.optional(),
  /** The split of rows the per-person columns do not split; the book's default split when left out. */
  splitMode: z.enum(COST_BOOK_SPLIT_MODES).optional(),
});

const mapText = z.string().trim().min(1).max(200);

/**
 * The options of `POST /costs/import`, sent as the multipart part `options` (JSON text). Every field is optional:
 * `{}` (or no part at all) asks for a preview of what the server proposes.
 */
export const costImportOptionsSchema = z.strictObject({
  /** True (the default): parse and answer what would be booked, write nothing. False: book everything in one transaction. */
  dryRun: z.boolean().default(true),
  /** The sheet to read, by name; the first visible sheet with values when left out. */
  sheet: z.string().min(1).max(200).optional(),
  /** The header row as the spreadsheet numbers it (1 = the first row); 0: the sheet has none. Found by the server when left out. */
  headerRow: z.number().int().min(0).max(COST_IMPORT_MAX_HEADER_ROW).optional(),
  mapping: costImportMappingInputSchema.optional(),
  defaults: costImportDefaultsInputSchema.optional(),
  /** Category texts of the sheet and the category each stands for; compared without regard to case. */
  categoryMap: z
    .array(z.strictObject({ text: mapText, category: costCategorySchema }))
    .max(500)
    .optional(),
  /** Book texts of the sheet and the open book each stands for. */
  bookMap: z
    .array(z.strictObject({ text: mapText, bookId: idSchema }))
    .max(200)
    .optional(),
  /** Payer and recipient texts and the member each stands for (null: not a member, an error on such a row). */
  personMap: z
    .array(z.strictObject({ text: mapText, userId: idSchema.nullable() }))
    .max(200)
    .optional(),
  /**
   * Payments between two people: recorded as payments (`/settlements`, the default; only the receiver or an administrator
   * records one, so the others are left out as `payments_skipped`) or all left out.
   */
  payments: z.enum(["settlement", "skip"]).default("settlement"),
  /** Book rows that look like an entry that exists already (they are skipped by default). */
  includeDuplicates: z.boolean().default(false),
  /** Book the valid rows and leave out the invalid ones; without it booking is refused while a row has an error. */
  skipInvalid: z.boolean().default(false),
  /** Decisions for single rows (by row number): leave out, book as an entry, or record as a payment. */
  rowOverrides: z
    .array(
      z.strictObject({
        row: z.number().int().min(1),
        action: z.enum(COST_IMPORT_ROW_ACTIONS),
      }),
    )
    .max(COST_IMPORT_MAX_ROWS)
    .optional(),
  /** Which data rows `rows` shows: from the `offset`-th, `limit` of them (100 by default, at most 500). */
  preview: z
    .strictObject({
      offset: z.number().int().min(0).default(0),
      limit: z
        .number()
        .int()
        .min(0)
        .max(COST_IMPORT_MAX_PREVIEW_ROWS)
        .default(COST_IMPORT_DEFAULT_PREVIEW_ROWS),
    })
    .optional(),
});
export type CostImportOptions = z.output<typeof costImportOptionsSchema>;

/** The options as JSON Schema, so the OpenAPI document describes the JSON text of the `options` part. */
function optionsJsonSchema(): Record<string, unknown> {
  const schema: Record<string, unknown> = z.toJSONSchema(
    costImportOptionsSchema,
    { io: "input", target: "draft-2020-12" },
  );
  delete schema.$schema;
  return schema;
}

const optionsPart = z
  .string()
  .max(COST_IMPORT_MAX_OPTIONS_CHARS)
  .transform((text, ctx): unknown => {
    if (text.trim() === "") return {};
    try {
      return JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      ctx.addIssue({ code: "custom", message: "options is not valid JSON" });
      return z.NEVER;
    }
  })
  .pipe(costImportOptionsSchema)
  .meta({
    description:
      "JSON text with the import options (dryRun, sheet, headerRow, mapping, defaults, categoryMap, bookMap, personMap, payments, includeDuplicates, skipInvalid, rowOverrides, preview): `contentSchema` describes them.",
    contentMediaType: "application/json",
    contentSchema: optionsJsonSchema(),
  });

/** Multipart form fields: the spreadsheet as `file`, the options as JSON text in `options`. */
export const costImportRequestSchema = z.strictObject({
  file: z.file(),
  options: optionsPart.optional(),
});
export type CostImportRequest = z.output<typeof costImportRequestSchema>;

const issueSchema = z.object({
  field: z.enum(COST_IMPORT_FIELDS).nullable(),
  code: z.enum(COST_IMPORT_ROW_CODES),
  /** English, for logs and developers; a client words the code itself. */
  message: z.string(),
  /** The cell text the issue is about (at most 100 characters), when there is one. */
  value: z.string().nullable(),
});

const partSchema = z.object({
  userId: z.string(),
  /** Minor units, signed like the entry; the parts of an entry add up to its amount. */
  amountMinor: z.number().int(),
});

/** A cost entry as booking would create it (the fields of `POST /costs`). */
const plannedEntrySchema = z.object({
  bookId: z.string(),
  date: dateSchema,
  title: z.string(),
  amountMinor: z.number().int(),
  currency: z.string(),
  category: costCategorySchema,
  payee: z.string().nullable(),
  notes: z.string().nullable(),
  paidByUserId: z.string().nullable(),
  splitMode: costSplitModeSchema,
  /** Who shares an `equal` split when not everybody does; null otherwise. */
  participantIds: z.array(z.string()).nullable(),
  /** The exact parts of a `custom` split; null otherwise. */
  shareAmounts: z
    .array(z.object({ userId: z.string(), amountMinor: z.number().int() }))
    .nullable(),
  /** Who bears what, as the entry will be split (empty for `none`). */
  parts: z.array(partSchema),
  countsAsExpense: z.boolean(),
  deductible: costDeductibleSchema,
  /** Tag names; those that do not exist yet are in `newTags`. */
  tags: z.array(z.string()),
  assetId: z.string().nullable(),
  roomId: z.string().nullable(),
  defectId: z.string().nullable(),
});

/** A payment between two people as booking would record it (`POST /settlements`). */
const plannedPaymentSchema = z.object({
  bookId: z.string(),
  date: dateSchema,
  fromUserId: z.string(),
  toUserId: z.string(),
  amountMinor: z.number().int(),
  currency: z.string(),
  note: z.string().nullable(),
});

const rowSchema = z.object({
  /** The row number as the spreadsheet shows it. */
  row: z.number().int(),
  action: z.enum(COST_IMPORT_ROW_ACTIONS),
  /** Why the row books nothing; null when it books something. */
  skipReason: z.enum(COST_IMPORT_SKIP_REASONS).nullable(),
  /** What could be read of the row, also when it has errors. */
  summary: z.object({
    date: dateSchema.nullable(),
    title: z.string().nullable(),
    amountMinor: z.number().int().nullable(),
    currency: z.string().nullable(),
  }),
  /**
   * What the row stands for as this run reads it: its entries as booking creates them, one or one per payer when several
   * people paid (`several_payers`), also for a row that is skipped as a duplicate or as already imported; empty for a
   * payment and for a row with errors. A row of several payers some of whose entries were booked from this file before
   * lists all of them; booking adds the missing ones only.
   */
  entries: z.array(plannedEntrySchema),
  payment: plannedPaymentSchema.nullable(),
  /**
   * An entry with the same book, date, amount, currency and title (or the same payment) exists already. Never set on a
   * payment that is left out (`payments: skip`, or one the caller may not record: only its receiver or an administrator does).
   */
  duplicate: z.boolean(),
  /**
   * The caller booked this very row of this very file before, under any of its keys: as entries or as a payment, read with
   * whatever mapping, defaults or overrides. It is skipped (`already_imported`) and nothing of it is booked again, also when
   * this run reads it differently (the warning `imported_differently`) or cannot read it (its `errors` say why; they stop
   * nothing). False for a row of several payers whose missing entries are booked again (see `imported_partially`).
   */
  alreadyImported: z.boolean(),
  errors: z.array(issueSchema),
  warnings: z.array(issueSchema),
});

const textCount = z.object({ text: z.string(), count: z.number().int() });

const columnsOutputSchema = z.object(
  Object.fromEntries(
    Object.keys(costImportColumnsInputSchema.shape).map((key) => [
      key,
      z.number().int().nullable(),
    ]),
  ) as Record<
    keyof typeof costImportColumnsInputSchema.shape,
    z.ZodNullable<z.ZodNumber>
  >,
);

export const costImportResultSchema = z.object({
  /** True when nothing was written. */
  dryRun: z.boolean(),
  file: z.object({
    format: z.enum(COST_IMPORT_FORMATS),
    bytes: z.number().int(),
    /** SHA-256 of the file (hex); booking derives the rows' idempotency keys from it. */
    sha256: z.string(),
    /** The workbook counts dates from 1904 (old Mac Excel). */
    date1904: z.boolean(),
    /** The separator of a CSV file; null for a workbook. */
    delimiter: z.string().nullable(),
  }),
  /** Every sheet of the workbook (a CSV file is one sheet named `csv`), with how many rows hold a value. */
  sheets: z.array(
    z.object({ name: z.string(), hidden: z.boolean(), rows: z.number().int() }),
  ),
  /** The sheet that was read. */
  sheet: z.string(),
  layout: z.enum(COST_IMPORT_LAYOUTS),
  /** The header row as the spreadsheet numbers it; 0 for a sheet without one. */
  headerRow: z.number().int(),
  columns: z.array(
    z.object({
      index: z.number().int(),
      /** `A`, `B`, ... `AA`. */
      letter: z.string(),
      header: z.string(),
      /** The first few values below the header, as text. */
      samples: z.array(z.string()),
      kind: z.enum(COST_IMPORT_COLUMN_KINDS),
    }),
  ),
  /** The mapping that was used: the request's where it gave one, else the proposal. Send it back changed to remap. */
  mapping: z.object({
    columns: columnsOutputSchema,
    persons: z.object({
      mode: z.enum(COST_IMPORT_PERSON_MODES),
      shareUnit: z.enum(COST_IMPORT_SHARE_UNITS),
      columns: z.array(
        z.object({
          column: z.number().int(),
          role: z.enum(COST_IMPORT_PERSON_ROLES),
          userId: z.string().nullable(),
        }),
      ),
    }),
    dateOrder: z.enum(COST_IMPORT_DATE_ORDERS).nullable(),
    decimalSeparator: z.enum([".", ","]).nullable(),
  }),
  /** How text dates were read: the order used, and whether the column needs `mapping.dateOrder` to be read at all. */
  dates: z.object({
    order: z.enum(COST_IMPORT_DATE_ORDERS).nullable(),
    needsOrder: z.boolean(),
  }),
  /**
   * How text amounts were read: the decimal separator used (`mapping.decimalSeparator`, else what the amount and person
   * columns tell; null when nothing told it), and whether a row has an amount that reads both ways (`amount_ambiguous`), so
   * `mapping.decimalSeparator` is needed.
   */
  amounts: z.object({
    separator: z.enum([".", ","]).nullable(),
    needsSeparator: z.boolean(),
  }),
  /** The defaults that were applied (`bookId` is always a book). */
  defaults: z.object({
    bookId: z.string(),
    paidByUserId: z.string().nullable(),
    category: costCategorySchema,
    currency: z.string(),
    splitMode: z.enum(COST_SPLIT_MODES).nullable(),
  }),
  /** The data rows of `preview` (offset and limit), in sheet order. */
  rows: z.array(rowSchema),
  /** Every row with an error, a warning or the duplicate flag, then the total lines left out (`skipReason` `footer`), at most 500. */
  issues: z.array(rowSchema),
  issuesTruncated: z.boolean(),
  preview: z.object({
    offset: z.number().int(),
    limit: z.number().int(),
    /** How many data rows there are to page through. */
    total: z.number().int(),
  }),
  /**
   * Always the whole sheet, whatever `rows` shows. Every number but `empty`, `footer`, `entries` and `otherCurrency` counts
   * data rows (`rows`), and they add up: `rows = entryRows + payments + skipped` and `rows = valid + invalid`. Empty rows and
   * total lines are not data rows (`preview.total = rows + footer`; empty rows are not listed at all).
   */
  counts: z.object({
    /** Rows below the header that hold a value and are not a total line. */
    rows: z.number().int(),
    /** Rows without any value between the header and the last row, not listed. */
    empty: z.number().int(),
    /** Total and balance lines at the end, listed with `skipReason` `footer`. */
    footer: z.number().int(),
    /** `rows - invalid`. */
    valid: z.number().int(),
    /** Rows skipped for their errors (`skipReason` `invalid`); a row that is `alreadyImported` is not among them. */
    invalid: z.number().int(),
    /** Rows with the `duplicate` flag, booked (`includeDuplicates`) or not. */
    duplicates: z.number().int(),
    alreadyImported: z.number().int(),
    /** Rows that book cost entries (`action` `entry`): one entry each, or one per payer. */
    entryRows: z.number().int(),
    /** Rows that record a payment between two people (`action` `payment`), one payment each. */
    payments: z.number().int(),
    /** Rows that book nothing (`action` `skip`: override, invalid, already imported, payments skipped, duplicate). */
    skipped: z.number().int(),
    /**
     * `skipped` by `skipReason`: every reason a data row can have, each present (0 when none), adding up to `skipped`.
     * Empty rows and total lines are `empty` and `footer`.
     */
    skippedBy: z.object({
      override: z.number().int(),
      invalid: z.number().int(),
      already_imported: z.number().int(),
      payments_skipped: z.number().int(),
      duplicate: z.number().int(),
    }),
    /** Cost entries booking creates (or created). */
    entries: z.number().int(),
    severalPayers: z.number().int(),
    /** Rows booked in a currency other than the household's: balances and totals leave them out. */
    otherCurrency: z.number().int(),
    /** Rows with at least one warning. */
    warnings: z.number().int(),
  }),
  /** What booking adds up to, per currency (entries and payments that are booked, not skipped ones). */
  totals: z.array(
    z.object({
      currency: z.string(),
      entries: z.number().int(),
      amountMinor: z.number().int(),
      payments: z.number().int(),
      paymentsMinor: z.number().int(),
    }),
  ),
  /** Texts that matched nothing and that no map of the request names, with how many rows had them (at most 200 each). */
  unmatched: z.object({
    /** These rows took `defaults.category`; `categoryMap` maps them. */
    categories: z.array(textCount),
    /** Rows with these books are errors (`unknown_book`); `bookMap` maps them. */
    books: z.array(textCount),
    /** Payers and recipients that match no member (`unknown_person`); `personMap` maps them. */
    people: z.array(textCount),
  }),
  /**
   * The entries of `categoryMap`, `bookMap` and `personMap` that resolved texts of the sheet, with how many rows they
   * resolved and what they stand for; `text` as the request gave it. Entries whose text the sheet does not have are left
   * out, and so are texts that matched by themselves (a member's name, a book's name, a known category). A person mapped to
   * null is here (its rows are `unknown_person` errors), not in `unmatched`.
   */
  mapped: z.object({
    categories: z.array(
      z.object({
        text: z.string(),
        count: z.number().int(),
        category: costCategorySchema,
      }),
    ),
    books: z.array(
      z.object({
        text: z.string(),
        count: z.number().int(),
        bookId: z.string(),
      }),
    ),
    people: z.array(
      z.object({
        text: z.string(),
        count: z.number().int(),
        userId: z.string().nullable(),
      }),
    ),
  }),
  /** Tags the rows name that do not exist yet: booking creates them. */
  newTags: z.array(textCount),
  /** Only when booked: what was written. */
  booked: z
    .object({
      entries: z.number().int(),
      payments: z.number().int(),
      tagsCreated: z.number().int(),
      /** The years of the entries and payments booked, each once, ascending (empty when nothing was booked). */
      years: z.array(z.number().int()),
    })
    .nullable(),
});
export type CostImportResult = z.infer<typeof costImportResultSchema>;
export type CostImportRow = z.infer<typeof rowSchema>;
export type CostImportIssue = z.infer<typeof issueSchema>;
export type CostImportPlannedEntry = z.infer<typeof plannedEntrySchema>;
export type CostImportPlannedPayment = z.infer<typeof plannedPaymentSchema>;
