import { describe, expect, it } from "vitest";
import {
  COST_IMPORT_COLUMN_KINDS,
  COST_IMPORT_DATE_ORDERS,
  COST_IMPORT_ERROR_CODES,
  COST_IMPORT_FIELDS,
  COST_IMPORT_FORMATS,
  COST_IMPORT_LAYOUTS,
  COST_IMPORT_PERSON_MODES,
  COST_IMPORT_PERSON_ROLES,
  COST_IMPORT_ROW_ACTIONS,
  COST_IMPORT_ROW_CODES,
  COST_IMPORT_SHARE_UNITS,
  COST_IMPORT_SKIP_REASONS,
  COST_IMPORT_TOO_LARGE_LIMITS,
} from "#lib/api/enums.ts";
import {
  COST_IMPORT_MAX_ENTRIES,
  COST_IMPORT_MAX_FILE_BYTES,
  COST_IMPORT_MAX_ROWS,
} from "#lib/api/schemas/cost-import.ts";
import { formatBytes } from "#lib/attachments/files.ts";
import { formatNumber } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import { getLocale, overwriteGetLocale } from "#lib/paraglide/runtime.js";
import {
  importColumnKindLabels,
  importDateOrderLabels,
  importErrorMessages,
  importFieldLabels,
  importFormatLabels,
  importLayoutLabels,
  importPersonModeLabels,
  importRoleLabels,
  importRowActionLabels,
  importRowCodeLabels,
  importShareUnitLabels,
  importSkipReasonLabels,
  importTooLargeMessages,
  mappingFieldLabel,
} from "./import-labels";

const baseGetLocale = getLocale;

/** Runs `check` with the messages of `locale`, then goes back to the base locale. */
function inLocale(locale: "de" | "en", check: () => void) {
  overwriteGetLocale(() => locale);
  try {
    check();
  } finally {
    overwriteGetLocale(baseGetLocale);
  }
}

const tables: [string, readonly string[], Record<string, () => string>][] = [
  ["layouts", COST_IMPORT_LAYOUTS, importLayoutLabels],
  ["formats", COST_IMPORT_FORMATS, importFormatLabels],
  ["fields", COST_IMPORT_FIELDS, importFieldLabels],
  ["person modes", COST_IMPORT_PERSON_MODES, importPersonModeLabels],
  ["share units", COST_IMPORT_SHARE_UNITS, importShareUnitLabels],
  ["roles", COST_IMPORT_PERSON_ROLES, importRoleLabels],
  ["date orders", COST_IMPORT_DATE_ORDERS, importDateOrderLabels],
  ["column kinds", COST_IMPORT_COLUMN_KINDS, importColumnKindLabels],
  ["skip reasons", COST_IMPORT_SKIP_REASONS, importSkipReasonLabels],
  ["row actions", COST_IMPORT_ROW_ACTIONS, importRowActionLabels],
  ["row codes", COST_IMPORT_ROW_CODES, importRowCodeLabels],
];

describe("labels of the import", () => {
  for (const locale of ["de", "en"] as const) {
    describe(locale, () => {
      it.each(tables)(
        "words every value of the %s, and nothing else",
        (_, values, labels) => {
          inLocale(locale, () => {
            expect(Object.keys(labels).sort()).toEqual([...values].sort());
            for (const value of values) {
              const text = labels[value]?.();
              expect([value, typeof text]).toEqual([value, "string"]);
              expect((text as string).trim()).not.toBe("");
            }
          });
        },
      );

      it("words every refusal of the import", () => {
        inLocale(locale, () => {
          expect(Object.keys(importErrorMessages).sort()).toEqual(
            [...COST_IMPORT_ERROR_CODES].sort(),
          );
          for (const code of COST_IMPORT_ERROR_CODES) {
            const text = importErrorMessages[code]({});
            expect([code, text.trim() === ""]).toEqual([code, false]);
          }
        });
      });

      it("words every limit a file can be too large by, each in its own way", () => {
        inLocale(locale, () => {
          expect(Object.keys(importTooLargeMessages).sort()).toEqual(
            [...COST_IMPORT_TOO_LARGE_LIMITS].sort(),
          );
          const texts = COST_IMPORT_TOO_LARGE_LIMITS.map((limit) =>
            importErrorMessages.too_large({ limit }),
          );
          for (const text of texts) expect(text.trim()).not.toBe("");
          expect(new Set(texts).size).toBe(texts.length);
        });
      });
    });
  }

  it("asks for a smaller file when the request is over the body limit", () => {
    expect(importErrorMessages.too_large({ limit: "request" })).toBe(
      m.costs_import_error_too_large_request({
        max: formatBytes(COST_IMPORT_MAX_FILE_BYTES),
      }),
    );
  });

  it("names the entries an import would book and the most it may", () => {
    expect(
      importErrorMessages.too_large({
        limit: "costs",
        max: 15000,
        entries: 16200,
      }),
    ).toBe(
      m.costs_import_error_too_large_costs({
        max: formatNumber(15000),
        entries: formatNumber(16200),
      }),
    );
    // The cap is the household's (fewer with many members): never a number of its own when the answer names none.
    expect(importErrorMessages.too_large({ limit: "costs", max: 5000 })).toBe(
      m.costs_import_error_too_large_costs_plain({ max: formatNumber(5000) }),
    );
    expect(importErrorMessages.too_large({ limit: "costs" })).toBe(
      m.costs_import_error_too_large_costs_unknown(),
    );
    expect(importErrorMessages.too_large({ limit: "costs" })).not.toContain(
      formatNumber(COST_IMPORT_MAX_ENTRIES),
    );
    expect(importErrorMessages.too_large({ limit: "memory" })).toBe(
      m.costs_import_error_too_large_memory(),
    );
  });

  it("names the limit a file is too large by", () => {
    const file = importErrorMessages.too_large({ limit: "file" });
    expect(file).toContain("5");
    expect(importErrorMessages.too_large({ limit: "entries" })).toBe(
      m.costs_import_error_too_large_entries(),
    );
    expect(importErrorMessages.too_large({ limit: "unzipped" })).toBe(
      m.costs_import_error_too_large_unzipped(),
    );
    expect(importErrorMessages.too_large({})).toBe(file);
  });

  it("names the limits of rows and columns", () => {
    expect(importErrorMessages.too_many_rows({ limit: 5000 })).toBe(
      m.costs_import_error_too_many_rows({ max: formatNumber(5000) }),
    );
    expect(importErrorMessages.too_many_rows({})).toBe(
      m.costs_import_error_too_many_rows({
        max: formatNumber(COST_IMPORT_MAX_ROWS),
      }),
    );
    expect(importErrorMessages.too_many_columns({ limit: 64, row: 3 })).toBe(
      m.costs_import_error_too_many_columns({ max: formatNumber(64) }),
    );
  });

  it("points to the other sheets when the sheet read is over a cap and there are some", () => {
    const sheets = [
      { name: "Kosten", hidden: false, rows: 9000 },
      { name: "Archiv", hidden: false, rows: 40 },
    ];
    expect(
      importErrorMessages.too_many_rows({
        limit: 5000,
        sheets,
        sheet: "Kosten",
      }),
    ).toBe(
      m.costs_import_error_too_many_rows_sheets({ max: formatNumber(5000) }),
    );
    expect(
      importErrorMessages.too_many_rows({
        limit: 5000,
        sheets: sheets.slice(0, 1),
      }),
    ).toBe(m.costs_import_error_too_many_rows({ max: formatNumber(5000) }));
    expect(
      importErrorMessages.too_many_columns({
        limit: 64,
        sheets,
        sheet: "Kosten",
      }),
    ).toBe(
      m.costs_import_error_too_many_columns_sheets({ max: formatNumber(64) }),
    );
  });

  it("names the part of the mapping that does not fit", () => {
    expect(
      importErrorMessages.mapping_invalid({ field: "mapping.persons.columns" }),
    ).toBe(
      m.costs_import_error_mapping_invalid({
        field: m.costs_import_field_persons(),
      }),
    );
    expect(mappingFieldLabel("defaults.bookId")).toBe(m.cost_book());
    expect(mappingFieldLabel("personMap.3.userId")).toBe(
      m.costs_import_unmatched_people(),
    );
    expect(importErrorMessages.mapping_invalid({ field: "x.y" })).toBe(
      m.costs_import_error_mapping_invalid_plain(),
    );
    expect(importErrorMessages.mapping_invalid({})).toBe(
      m.costs_import_error_mapping_invalid_plain(),
    );
  });

  it("points to the other sheets when no header row was found and there are some", () => {
    expect(importErrorMessages.no_header_row({ sheets: [{ name: "A" }] })).toBe(
      m.costs_import_error_no_header_row({ rows: 20 }),
    );
    expect(
      importErrorMessages.no_header_row({
        sheets: [{ name: "A" }, { name: "B" }],
      }),
    ).toBe(m.costs_import_error_no_header_row_sheets({ rows: 20 }));
  });

  it("counts the rows with errors", () => {
    expect(importErrorMessages.invalid_rows({ invalid: 3 })).toBe(
      m.costs_import_error_invalid_rows({ count: 3 }),
    );
  });
});
