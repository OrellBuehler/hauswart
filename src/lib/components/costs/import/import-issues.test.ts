import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostImportRow } from "#lib/api/schemas/cost-import.ts";
import { newImportForm } from "#lib/costs/import-form.ts";
import { m } from "#lib/paraglide/messages.js";
import ImportIssues from "./import-issues.svelte";

const row = (
  row: number,
  over: Partial<CostImportRow> = {},
): CostImportRow => ({
  row,
  action: "entry",
  skipReason: null,
  summary: { date: null, title: "Brot", amountMinor: null, currency: null },
  entries: [],
  payment: null,
  duplicate: false,
  alreadyImported: false,
  errors: [],
  warnings: [],
  ...over,
});

const footer = row(14, {
  action: "skip",
  skipReason: "footer",
  summary: { date: null, title: "Total", amountMinor: 12345, currency: "CHF" },
});

const html = (issues: CostImportRow[]) =>
  render(ImportIssues as never, {
    props: {
      result: { issues, issuesTruncated: false } as never,
      form: newImportForm(),
      people: new Map(),
      books: new Map(),
      onaction: () => {},
    } as never,
  }).body;

describe("ImportIssues", () => {
  it("lists the total lines as information, counted neither as rows to check nor as errors", () => {
    const body = html([
      row(3, {
        action: "skip",
        skipReason: "invalid",
        errors: [
          {
            code: "invalid_date",
            field: "date",
            message: "x",
            value: "morgen",
          },
        ],
      }),
      footer,
    ]);
    expect(body).toContain(
      m.costs_import_issues_count({ count: 1, errors: 1 }),
    );
    expect(body).toContain(m.costs_import_footer_row());
    expect(body).toContain("Total");
  });

  it("says that nothing needs checking when only total lines are listed", () => {
    const body = html([footer]);
    expect(body).toContain(m.costs_import_issues_none_short());
    expect(body).toContain(m.costs_import_issues_none());
    expect(body).toContain(m.costs_import_footer_row());
    expect(body).not.toContain(m.costs_import_error_label());
  });
});
