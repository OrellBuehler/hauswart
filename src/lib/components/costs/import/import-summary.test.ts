import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
import { newImportForm } from "#lib/costs/import-form.ts";
import { m } from "#lib/paraglide/messages.js";
import ImportSummary from "./import-summary.svelte";

const counts = (
  over: Partial<CostImportResult["counts"]>,
): CostImportResult["counts"] => ({
  rows: 12,
  empty: 0,
  footer: 1,
  valid: 11,
  invalid: 1,
  duplicates: 2,
  alreadyImported: 4,
  entryRows: 3,
  payments: 1,
  skipped: 8,
  entries: 4,
  severalPayers: 1,
  otherCurrency: 0,
  warnings: 2,
  ...over,
});

const html = (c: CostImportResult["counts"]) =>
  render(ImportSummary as never, {
    props: {
      result: { counts: c, totals: [], issues: [] } as never,
      form: newImportForm(),
      answeredIncludeDuplicates: false,
      currency: "CHF",
      onchange: () => {},
    } as never,
  }).body;

const numbers = (body: string) =>
  [...body.matchAll(/<dd[^>]*>\s*(\d+)/g)].map((hit) => Number(hit[1]));

describe("ImportSummary", () => {
  it("splits the rows into those with entries, payments and those left out, adding up", () => {
    const body = html(counts({}));
    expect(body).toContain(m.costs_import_summary_rows({ count: 12 }));
    expect(numbers(body)).toEqual([3, 1, 8]);
    expect(numbers(body).reduce((a, b) => a + b, 0)).toBe(12);
    expect(body).toContain(m.costs_import_n_entries({ count: 4 }));
  });

  it("says why rows are left out, adding up to those left out", () => {
    const body = html(counts({}));
    expect(body).toContain(m.costs_import_skipped_already({ count: 4 }));
    expect(body).toContain(m.costs_import_skipped_invalid({ count: 1 }));
    expect(body).toContain(m.costs_import_skipped_duplicates({ count: 2 }));
    expect(body).toContain(m.costs_import_skipped_other({ count: 1 }));
  });

  it("names total lines apart from the rows", () => {
    expect(html(counts({}))).toContain(
      m.costs_import_footer_note({ count: 1 }),
    );
    expect(html(counts({ footer: 0 }))).not.toContain(
      m.costs_import_footer_note({ count: 1 }),
    );
  });

  it("says when every row was booked before", () => {
    const body = html(
      counts({
        entryRows: 0,
        payments: 0,
        entries: 0,
        skipped: 12,
        alreadyImported: 12,
        invalid: 0,
        valid: 12,
        duplicates: 0,
      }),
    );
    expect(body).toContain(m.costs_import_already_all({ count: 12 }));
  });
});
