import { describe, expect, it } from "vitest";
import { csvBytes } from "#lib/testing/fixtures/spreadsheets.ts";
import { decodeText, detectDelimiter, parseCsv } from "./csv-text";
import { CostImportError } from "./errors";
import { parseFile } from "./parse";

const enc = (s: string) => new TextEncoder().encode(s);

describe("decodeText", () => {
  it.each([
    [
      "UTF-8 with a byte order mark",
      Uint8Array.from([0xef, 0xbb, 0xbf, ...enc("Währung")]),
      "Währung",
    ],
    ["UTF-8 without one", enc("Währung"), "Währung"],
    [
      "UTF-16 LE (Excel's Unicode text)",
      Uint8Array.from([
        0xff,
        0xfe,
        ...Array.from("Wä").flatMap((c) => [c.charCodeAt(0), 0]),
      ]),
      "Wä",
    ],
    ["UTF-16 BE", Uint8Array.from([0xfe, 0xff, 0, 0x57, 0, 0xe4]), "Wä"],
    [
      "Windows-1252 (Excel's plain CSV)",
      Uint8Array.from([0x57, 0xe4, 0x80]),
      "Wä€",
    ],
  ])("reads %s", (_name, bytes, text) => {
    expect(decodeText(bytes)).toBe(text);
  });

  it("refuses binary data", () => {
    expect(() => decodeText(Uint8Array.from([0x41, 0, 0x42]))).toThrowError(
      CostImportError,
    );
  });
});

describe("detectDelimiter", () => {
  it.each([
    ["date;title;amount\n2024-01-01;Brot;4,50\n2024-01-02;Milch;1,20", ";"],
    [
      'Date,Description,Cost\n2024-01-01,Bread,4.50\n2024-01-02,"Milk, fresh",1.20',
      ",",
    ],
    ["Datum\tTitel\tBetrag\n2024-01-01\tBrot\t4,50", "\t"],
    ["a|b|c\n1|2|3", "|"],
  ])("finds the separator of %j", (text, delimiter) => {
    expect(detectDelimiter(text)).toBe(delimiter);
  });
});

describe("parseCsv", () => {
  it("reads quotes, doubled quotes, line breaks inside quotes and every line end", () => {
    const { rows, delimiter } = parseCsv(
      'Titel;Notiz;Betrag\r\n"Brot; dunkel";"Er sagte ""gut""\nzweite Zeile";4.50\rMilch;;1.20\n\n;;\nKäse; ;3\n',
    );
    expect(delimiter).toBe(";");
    expect(rows).toEqual([
      { r: 0, cells: ["Titel", "Notiz", "Betrag"] },
      { r: 1, cells: ["Brot; dunkel", 'Er sagte "gut"\nzweite Zeile', "4.50"] },
      { r: 2, cells: ["Milch", null, "1.20"] },
      { r: 5, cells: ["Käse", null, "3"] },
    ]);
  });

  it("honours Excel's sep= line and takes the apostrophe off text guarded against formulas", () => {
    const { rows, delimiter } = parseCsv("sep=,\na,b\n'=SUM(A1),'-12.50\n");
    expect(delimiter).toBe(",");
    expect(rows).toEqual([
      { r: 0, cells: ["a", "b"] },
      { r: 1, cells: ["=SUM(A1)", "-12.50"] },
    ]);
  });

  it("refuses a value beyond column 64 and too many rows, never cuts them off", () => {
    const wide = Array.from({ length: 65 }, (_, i) => `c${i}`).join(";");
    expect(() => parseCsv(`${wide}\n`)).toThrowError(
      expect.objectContaining({ code: "too_many_columns" }),
    );
    expect(
      parseCsv(`${wide.replace(/;c64$/, ";")}\n`).rows[0]!.cells,
    ).toHaveLength(64);
    const tall = Array.from({ length: 11_001 }, (_, i) => String(i)).join("\n");
    expect(() => parseCsv(tall)).toThrowError(
      expect.objectContaining({ code: "too_many_rows" }),
    );
  });

  it("reads a whole file as one sheet named csv", () => {
    const parsed = parseFile({
      bytes: csvBytes([
        ["Datum", "Betrag"],
        ["2024-01-02", "5"],
      ]),
    });
    expect(parsed).toMatchObject({
      format: "csv",
      sheet: "csv",
      sheets: [{ name: "csv", hidden: false, rows: 2 }],
      delimiter: ";",
    });
    expect(() =>
      parseFile({ bytes: csvBytes([["a"]]), sheet: "Tabelle1" }),
    ).toThrowError(expect.objectContaining({ code: "unknown_sheet" }));
  });
});
