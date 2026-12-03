import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { m } from "#lib/paraglide/messages.js";
import ImportOverview from "./import-overview.svelte";

const sheets = [
  { name: "Alles", hidden: false, rows: 5201 },
  { name: "Klein", hidden: false, rows: 3 },
];

const html = (props: Record<string, unknown>) =>
  render(ImportOverview as never, {
    props: {
      result: null,
      sheets,
      sheet: "Alles",
      headerRow: undefined,
      onsheet: () => {},
      onheader: () => {},
      ...props,
    } as never,
  }).body;

describe("ImportOverview", () => {
  it("offers only the other sheets when the sheet read was refused for its size", () => {
    const body = html({ header: false });
    expect(body).toContain(m.costs_import_overview_title_sheet());
    expect(body).toContain('id="import-sheet"');
    expect(body).toContain(
      m.costs_import_sheet_rows({ name: "Alles", count: 5201 }),
    );
    expect(body).not.toContain('id="import-header"');
  });

  it("offers the header row too when it is to be picked", () => {
    const body = html({});
    expect(body).toContain(m.costs_import_overview_title());
    expect(body).toContain('id="import-header"');
  });
});
