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
  skippedBy: {
    override: 1,
    invalid: 1,
    already_imported: 4,
    payments_skipped: 0,
    duplicate: 2,
  },
  entries: 4,
  severalPayers: 1,
  otherCurrency: 0,
  warnings: 2,
  ...over,
});

const html = (
  c: CostImportResult["counts"],
  issues: Partial<CostImportResult["issues"][number]>[] = [],
) =>
  render(ImportSummary as never, {
    props: {
      result: {
        counts: c,
        totals: [],
        issues,
        issuesTruncated: false,
      } as never,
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

  it("says why rows are left out, from the reasons the answer counts", () => {
    const body = html(counts({}));
    expect(body).toContain(m.costs_import_skipped_already({ count: 4 }));
    expect(body).toContain(m.costs_import_skipped_invalid({ count: 1 }));
    expect(body).toContain(m.costs_import_skipped_duplicates({ count: 2 }));
    expect(body).toContain(m.costs_import_skipped_override({ count: 1 }));
    expect(body).not.toContain(m.costs_import_skipped_payments({ count: 0 }));
  });

  it("names the payments left out on their own, not as duplicates", () => {
    const body = html(
      counts({
        payments: 0,
        skipped: 3,
        alreadyImported: 0,
        invalid: 0,
        duplicates: 0,
        entryRows: 9,
        skippedBy: {
          override: 0,
          invalid: 0,
          already_imported: 0,
          payments_skipped: 3,
          duplicate: 0,
        },
      }),
    );
    expect(body).toContain(m.costs_import_skipped_payments({ count: 3 }));
    expect(body).not.toContain(m.costs_import_skipped_duplicates({ count: 3 }));
  });

  it("keeps the payments switch, which says who records a payment, while payments are left out", () => {
    const left = counts({
      payments: 0,
      skipped: 3,
      skippedBy: {
        override: 0,
        invalid: 0,
        already_imported: 0,
        payments_skipped: 3,
        duplicate: 0,
      },
    });
    expect(html(left)).toContain(m.costs_import_skip_payments_hint());
    expect(html(counts({ payments: 0 }))).not.toContain(
      m.costs_import_skip_payments_hint(),
    );
  });

  it("names total lines apart from the rows while the issues do not list them", () => {
    expect(html(counts({}))).toContain(
      m.costs_import_footer_note({ count: 1 }),
    );
    expect(html(counts({ footer: 0 }))).not.toContain(
      m.costs_import_footer_note({ count: 1 }),
    );
    // The issues name them, each as a total line that is not booked: said once.
    expect(
      html(counts({}), [{ row: 14, action: "skip", skipReason: "footer" }]),
    ).not.toContain(m.costs_import_footer_note({ count: 1 }));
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
