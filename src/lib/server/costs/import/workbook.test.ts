import { describe, expect, it } from "vitest";
import { budgetFrom, msOf } from "#lib/testing/timing.ts";
import {
  dateCell,
  dateCell1904,
  formulaCell,
  xlsBytes,
  xlsxBytes,
  withHugeDeclaredRange,
  type FixtureSheet,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { CostImportError } from "./errors";
import { parseFile } from "./parse";

const formats = [
  ["xlsx", xlsxBytes],
  ["xls", xlsBytes],
] as const;

function refusal(run: () => unknown): { code: string; details: unknown } {
  try {
    run();
  } catch (err) {
    if (err instanceof CostImportError) {
      return { code: err.code, details: err.details };
    }
    throw err;
  }
  throw new Error("expected a refusal");
}

describe.each(formats)("reading %s", (format, write) => {
  it("keeps text, numbers, booleans, date serials, percentages and formula results apart", () => {
    const parsed = parseFile({
      bytes: write([
        {
          name: "Kosten",
          rows: [
            ["Datum", "Titel", "Betrag", "Anteil", "Bezahlt", "Summe"],
            [
              dateCell("2023-03-15"),
              "Brot",
              19.989999999999998,
              { t: "n", v: 0.5, z: "0%" },
              true,
              formulaCell("C2*2", 39.98),
            ],
            [
              { t: "n", v: 39448, z: "yyyy-mm-dd" },
              "  ",
              -12.5,
              null,
              false,
              { t: "e", v: 0x2a },
            ],
          ],
        },
      ]),
    });
    expect(parsed.format).toBe(format);
    expect(parsed.rows).toEqual([
      {
        r: 0,
        cells: ["Datum", "Titel", "Betrag", "Anteil", "Bezahlt", "Summe"],
      },
      {
        r: 1,
        cells: [
          { serial: 45000 },
          "Brot",
          19.989999999999998,
          { percent: 0.5 },
          true,
          39.98,
        ],
      },
      {
        r: 2,
        cells: [{ serial: 39448 }, null, -12.5, null, false, { error: true }],
      },
    ]);
  });

  it("reports the 1904 date system and keeps the serials as they are", () => {
    const parsed = parseFile({
      bytes: write(
        [{ name: "Alt", rows: [["Datum"], [dateCell1904("2023-03-15")]] }],
        { date1904: true },
      ),
    });
    expect(parsed.date1904).toBe(true);
    expect(parsed.rows[1]!.cells).toEqual([{ serial: 43538 }]);
  });

  it("lists every sheet, reads the first visible one with values, and a hidden one when asked by name", () => {
    const sheets: FixtureSheet[] = [
      { name: "Leer", rows: [] },
      { name: "Versteckt", hidden: true, rows: [["geheim"], ["a"], ["b"]] },
      {
        name: "Daten",
        rows: [
          ["Datum", "Betrag"],
          ["2024-01-02", 5],
        ],
      },
    ];
    const parsed = parseFile({ bytes: write(sheets) });
    expect(parsed.sheets).toEqual([
      { name: "Leer", hidden: false, rows: 0 },
      { name: "Versteckt", hidden: true, rows: 3 },
      { name: "Daten", hidden: false, rows: 2 },
    ]);
    expect(parsed.sheet).toBe("Daten");
    expect(
      parseFile({ bytes: write(sheets), sheet: "Versteckt" }).rows,
    ).toHaveLength(3);
    expect(parseFile({ bytes: write(sheets), sheet: "versteckt" }).sheet).toBe(
      "Versteckt",
    );
    expect(
      refusal(() => parseFile({ bytes: write(sheets), sheet: "Nichts" })),
    ).toEqual({
      code: "unknown_sheet",
      details: { sheets: ["Leer", "Versteckt", "Daten"] },
    });
  });

  it("ignores a declared range of the whole sheet (A1:XFD1048576)", () => {
    const plain = write([
      {
        name: "Riesig",
        rows: [
          ["Datum", "Betrag"],
          ["2024-01-02", 5],
        ],
      },
    ]);
    const bytes = withHugeDeclaredRange(plain);
    // The range costs nothing: the file reads about as fast as without it.
    const budget = budgetFrom(() => parseFile({ bytes: plain }), 5, 100);
    let parsed: ReturnType<typeof parseFile> | undefined;
    expect(msOf(() => (parsed = parseFile({ bytes })))).toBeLessThan(budget);
    expect(parsed?.rows).toHaveLength(2);
  });

  it("keeps rows under a preamble where they are", () => {
    const parsed = parseFile({
      bytes: write([
        {
          name: "Export",
          rows: [["Gruppe: Ferien"], [], ["Titel", "Betrag"], ["Brot", 4.5]],
        },
      ]),
    });
    expect(parsed.rows.map((r) => r.r)).toEqual([0, 2, 3]);
  });

  it("refuses a value beyond column 64 and more rows than a sheet may have", () => {
    const wide = Array.from({ length: 65 }, (_, i) => `c${i}`);
    expect(
      refusal(() =>
        parseFile({ bytes: write([{ name: "Breit", rows: [wide] }]) }),
      ).code,
    ).toBe("too_many_columns");
    const tall: (string | number)[][] = [];
    for (let i = 0; i < 11_001; i++) tall.push([i + 1]);
    expect(
      refusal(() => parseFile({ bytes: write([{ name: "Lang", rows: tall }]) }))
        .code,
    ).toBe("too_many_rows");
  });
});
