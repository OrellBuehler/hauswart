import { unzipSync, zipSync, type Zippable } from "fflate";
import * as XLSX from "xlsx";
import { dayNumber } from "#lib/dates.ts";

/*
 * Spreadsheets for the import tests, built in code with SheetJS's writer: invented people and amounts only.
 */

export type FixtureCell = string | number | boolean | null | XLSX.CellObject;

export interface FixtureSheet {
  name: string;
  rows: FixtureCell[][];
  hidden?: boolean;
}

/** A date cell as Excel stores it: the 1900-system serial with a date format (no `Date`, no time zone). */
export function dateCell(iso: string, format = "dd.mm.yyyy"): XLSX.CellObject {
  return { t: "n", v: dayNumber(iso) - dayNumber("1899-12-30"), z: format };
}

/** The same date in the 1904 system. */
export function dateCell1904(iso: string): XLSX.CellObject {
  return {
    t: "n",
    v: dayNumber(iso) - dayNumber("1904-01-01"),
    z: "dd.mm.yyyy",
  };
}

/** A formula cell: the writer stores the formula and its cached value; the importer only ever reads the value. */
export function formulaCell(formula: string, cached: number): XLSX.CellObject {
  return { t: "n", v: cached, f: formula };
}

export function workbookOf(
  sheets: readonly FixtureSheet[],
  opts: { date1904?: boolean } = {},
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows as unknown[][]);
    XLSX.utils.book_append_sheet(wb, ws, sheet.name);
  }
  wb.Workbook = {
    Sheets: sheets.map((s) => ({ name: s.name, Hidden: s.hidden ? 1 : 0 })),
    WBProps: { date1904: opts.date1904 ?? false },
  };
  return wb;
}

/** An .xlsx file (zip, deflated as Excel writes it). */
export function xlsxBytes(
  sheets: readonly FixtureSheet[],
  opts: { date1904?: boolean } = {},
): Uint8Array {
  const out = XLSX.write(workbookOf(sheets, opts), {
    type: "array",
    bookType: "xlsx",
    compression: true,
  }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** A legacy .xls file (BIFF8 in a compound file). */
export function xlsBytes(
  sheets: readonly FixtureSheet[],
  opts: { date1904?: boolean } = {},
): Uint8Array {
  const out = XLSX.write(workbookOf(sheets, opts), {
    type: "array",
    bookType: "biff8",
  }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** CSV text as bytes: `;` and a byte order mark by default, like the hauswart export. */
export function csvBytes(
  rows: readonly (readonly (string | number | null)[])[],
  opts: { delimiter?: string; bom?: boolean; eol?: string } = {},
): Uint8Array {
  const d = opts.delimiter ?? ";";
  const quote = (v: string | number | null) => {
    if (v === null) return "";
    const text = String(v);
    return /["\r\n]/.test(text) || text.includes(d)
      ? `"${text.replace(/"/g, '""')}"`
      : text;
  };
  const text = rows.map((r) => r.map(quote).join(d)).join(opts.eol ?? "\r\n");
  return new TextEncoder().encode((opts.bom === false ? "" : "﻿") + text);
}

/** A zip of the given parts, deflated unless `level` says otherwise. */
export function zipOf(
  files: Record<string, Uint8Array | string>,
  level: 0 | 6 = 6,
): Uint8Array {
  const input: Zippable = {};
  for (const [name, content] of Object.entries(files)) {
    input[name] =
      typeof content === "string" ? new TextEncoder().encode(content) : content;
  }
  return zipSync(input, { level });
}

/** The parts of a zip, unpacked (for tests that change an xlsx and pack it again; trusted input only). */
export function partsOf(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes);
}

/**
 * The same workbook with its first sheet declaring the whole grid as its range (xlsx `A1:XFD1048576`, BIFF8's largest
 * DIMENSIONS), patched into the written file: SheetJS's writer would walk such a range cell by cell.
 */
export function withHugeDeclaredRange(bytes: Uint8Array): Uint8Array {
  if (bytes[0] === 0x50) {
    const parts = partsOf(bytes);
    const name = "xl/worksheets/sheet1.xml";
    const xml = new TextDecoder()
      .decode(parts[name])
      .replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1:XFD1048576"/>');
    if (!xml.includes("A1:XFD1048576"))
      throw new Error("no dimension to patch");
    return zipOf({ ...parts, [name]: xml });
  }
  const cfb = XLSX.CFB.read(bytes, { type: "array" } as never);
  const entry = XLSX.CFB.find(cfb, "/Workbook");
  if (!entry) throw new Error("no Workbook stream");
  const stream = Uint8Array.from(entry.content as ArrayLike<number>);
  let patched = 0;
  for (let at = 0; at + 4 <= stream.length;) {
    const type = stream[at]! | (stream[at + 1]! << 8);
    const length = stream[at + 2]! | (stream[at + 3]! << 8);
    if (type === 0x0200 && length >= 14) {
      // rwMic (4), rwMac (4), colMic (2), colMac (2): rows up to 65536, columns up to 256
      stream.set([0x00, 0x00, 0x01, 0x00], at + 8);
      stream.set([0x00, 0x01], at + 14);
      patched++;
    }
    at += 4 + length;
  }
  if (patched === 0) throw new Error("no DIMENSIONS record to patch");
  entry.content = stream as never;
  return new Uint8Array(
    XLSX.CFB.write(cfb, { type: "array" } as never) as ArrayBuffer,
  );
}
