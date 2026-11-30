import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  SHEET_NS,
  compoundFile,
  csvBytes,
  handmadeXlsx,
  partsOf,
  propertySetClaiming,
  xlsWithStreams,
  xlsBytes,
  xlsxBytes,
  zipOf,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { checkCfb } from "./cfb";
import { rebuildXls } from "./xls";
import { prepareZip, sniff } from "./container";
import { budgetFrom, msOf } from "#lib/testing/timing.ts";
import { CostImportError } from "./errors";
import { parseFile } from "./parse";
import { readWorkbook } from "./workbook";

const sheet = [
  {
    name: "Kosten",
    rows: [
      ["Datum", "Titel", "Betrag"],
      ["2024-03-15", "Brot", 4.5],
    ],
  },
];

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

/** Reads an xlsx the way the parser does: rebuilt first, then through SheetJS with the real sheet names. */
function readXlsx(bytes: Uint8Array, wanted?: string) {
  const prepared = prepareZip(bytes);
  return readWorkbook(prepared.bytes, "xlsx", wanted, prepared.sheets);
}

const u32 = (b: Uint8Array, at: number) =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
const setU32 = (b: Uint8Array, at: number, v: number) => {
  b[at] = v & 0xff;
  b[at + 1] = (v >>> 8) & 0xff;
  b[at + 2] = (v >>> 16) & 0xff;
  b[at + 3] = (v >>> 24) & 0xff;
};
const setU16 = (b: Uint8Array, at: number, v: number) => {
  b[at] = v & 0xff;
  b[at + 1] = (v >>> 8) & 0xff;
};

/** Where the central directory header of `name` starts. */
function centralOf(bytes: Uint8Array, name: string): number {
  const decoder = new TextDecoder();
  for (let at = 0; at + 46 < bytes.length; at++) {
    if (u32(bytes, at) !== 0x02014b50) continue;
    const length = bytes[at + 28]! | (bytes[at + 29]! << 8);
    if (decoder.decode(bytes.subarray(at + 46, at + 46 + length)) === name) {
      return at;
    }
  }
  throw new Error(`no central header for ${name}`);
}

function eocdOf(bytes: Uint8Array): number {
  for (let at = bytes.length - 22; at >= 0; at--) {
    if (u32(bytes, at) === 0x06054b50) return at;
  }
  throw new Error("no end of central directory");
}

/** The methods of the entries of a zip, by name. */
function methodsOf(bytes: Uint8Array): Map<string, number> {
  const out = new Map<string, number>();
  const end = eocdOf(bytes);
  let at = u32(bytes, end + 16);
  const count = bytes[end + 10]! | (bytes[end + 11]! << 8);
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const nameLength = bytes[at + 28]! | (bytes[at + 29]! << 8);
    const extra = bytes[at + 30]! | (bytes[at + 31]! << 8);
    const comment = bytes[at + 32]! | (bytes[at + 33]! << 8);
    out.set(
      decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
      bytes[at + 10]! | (bytes[at + 11]! << 8),
    );
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

describe("sniff", () => {
  it.each([
    ["an xlsx archive", xlsxBytes(sheet), "zip"],
    ["a legacy workbook", xlsBytes(sheet), "cfb"],
    ["a CSV file", csvBytes([["a", "b"]]), "text"],
  ] as const)("reads %s by its first bytes", (_name, bytes, kind) => {
    expect(sniff(bytes)).toBe(kind);
  });

  it("refuses an empty and an oversized file", () => {
    expect(refusal(() => sniff(new Uint8Array(0))).code).toBe("empty");
    expect(refusal(() => sniff(new Uint8Array(5 * 1024 * 1024 + 1)))).toEqual({
      code: "too_large",
      details: { limit: "file" },
    });
  });
});

describe("xlsx archives", () => {
  it("repacks the parts stored without compression, and SheetJS reads the result", () => {
    const original = xlsxBytes(sheet);
    expect([...methodsOf(original).values()]).toContain(8);
    const repacked = prepareZip(original).bytes;
    expect(new Set(methodsOf(repacked).values())).toEqual(new Set([0]));
    const parsed = readXlsx(original);
    expect(parsed.rows.map((r) => r.cells)).toEqual([
      ["Datum", "Titel", "Betrag"],
      ["2024-03-15", "Brot", 4.5],
    ]);
  });

  it("hands SheetJS a package of its own: the cells, the shared strings, the number formats, and nothing else", () => {
    const parts = partsOf(
      xlsxBytes(
        [
          { name: "Kosten & mehr", rows: sheet[0]!.rows },
          { name: "Alt", hidden: true, rows: [["x"]] },
        ],
        { sharedStrings: true, date1904: true },
      ),
    );
    const enc = (s: string) => new TextEncoder().encode(s);
    const sheetXml = new TextDecoder()
      .decode(parts["xl/worksheets/sheet1.xml"])
      .replace(
        "</worksheet>",
        '<mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells><hyperlinks><hyperlink ref="A1:XFD1048576" location="x"/></hyperlinks><drawing r:id="rId9"/><legacyDrawing r:id="rId8"/></worksheet>',
      );
    const workbookXml = new TextDecoder()
      .decode(parts["xl/workbook.xml"])
      .replace(
        "</workbook>",
        '<definedNames><definedName name="x">Kosten!$A$1:$XFD$1048576</definedName></definedNames></workbook>',
      );
    const withExtras = zipOf({
      ...parts,
      "xl/workbook.xml": enc(workbookXml),
      "xl/worksheets/sheet1.xml": enc(sheetXml),
      "xl/worksheets/_rels/sheet1.xml.rels": enc(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>',
      ),
      "xl/drawings/drawing1.xml": enc("<xdr:wsDr/>"),
      "xl/media/image1.png": new Uint8Array(4096).fill(7),
      "xl/embeddings/oleObject1.bin": new Uint8Array(2048).fill(3),
      "xl/vbaProject.bin": new Uint8Array(1024).fill(1),
      "META-INF/manifest.xml": enc("<manifest/>"),
      "content.xml": enc("<office:document-content/>"),
      "docProps/thumbnail.jpeg": new Uint8Array(512).fill(9),
    });
    const repacked = prepareZip(withExtras).bytes;
    expect([...methodsOf(repacked).keys()].sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/sharedStrings.xml",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
    const rebuilt = partsOf(repacked);
    const text = (name: string) => new TextDecoder().decode(rebuilt[name]);
    expect(text("xl/worksheets/sheet1.xml")).not.toMatch(
      /hyperlink|mergeCell|drawing/,
    );
    expect(text("xl/workbook.xml")).not.toContain("definedName");
    const parsed = readXlsx(withExtras);
    expect(parsed).toMatchObject({
      date1904: true,
      sheets: [
        { name: "Kosten & mehr", hidden: false, rows: 2 },
        { name: "Alt", hidden: true, rows: 1 },
      ],
    });
    expect(parsed.rows[1]!.cells).toEqual(["2024-03-15", "Brot", 4.5]);
  });

  it("refuses a part that inflates beyond what it declares (a zip bomb with a small declared size)", () => {
    const parts = partsOf(xlsxBytes(sheet));
    const bomb = zipOf({
      ...parts,
      "xl/worksheets/sheet1.xml": `<worksheet>${" ".repeat(10 * 1024 * 1024)}</worksheet>`,
    });
    setU32(bomb, centralOf(bomb, "xl/worksheets/sheet1.xml") + 24, 1000);
    expect(refusal(() => prepareZip(bomb)).code).toBe("unreadable");
  });

  it("refuses a part that declares more than 16 MiB, or parts that declare more than 20 MiB together, without unpacking them", () => {
    const huge = zipOf({
      ...partsOf(xlsxBytes(sheet)),
      "xl/worksheets/sheet1.xml": `<worksheet>${" ".repeat(17 * 1024 * 1024)}</worksheet>`,
    });
    expect(refusal(() => prepareZip(huge))).toEqual({
      code: "too_large",
      details: { limit: "unzipped" },
    });
    const declared = xlsxBytes(sheet);
    setU32(
      declared,
      centralOf(declared, "xl/worksheets/sheet1.xml") + 24,
      0xfffffffe,
    );
    expect(refusal(() => prepareZip(declared)).code).toBe("too_large");
    const two = partsOf(
      xlsxBytes([sheet[0]!, { name: "Zwei", rows: [["x"]] }]),
    );
    const eleven = `<worksheet xmlns="${SHEET_NS}">${" ".repeat(11 * 1024 * 1024)}</worksheet>`;
    const together = zipOf({
      ...two,
      "xl/worksheets/sheet1.xml": eleven,
      "xl/worksheets/sheet2.xml": eleven,
    });
    expect(refusal(() => prepareZip(together))).toEqual({
      code: "too_large",
      details: { limit: "unzipped" },
    });
    // A part nobody refers to is never read, however large it says it is.
    const unread = zipOf({
      ...partsOf(xlsxBytes(sheet)),
      "xl/elsewhere.xml": new Uint8Array(17 * 1024 * 1024),
    });
    expect(readXlsx(unread).rows).toHaveLength(2);
  });

  it("refuses names with backslashes and names that differ only in case", () => {
    const parts = partsOf(xlsxBytes(sheet));
    expect(
      refusal(() =>
        prepareZip(zipOf({ ...parts, "xl\\worksheets\\x.xml": "<a/>" })),
      ).code,
    ).toBe("unreadable");
    expect(
      refusal(() =>
        prepareZip(
          zipOf({ ...parts, "XL/Workbook.xml": parts["xl/workbook.xml"]! }),
        ),
      ).code,
    ).toBe("unreadable");
  });

  it("refuses more than 500 entries", () => {
    const files: Record<string, string> = { "xl/workbook.xml": "<workbook/>" };
    for (let i = 0; i < 500; i++) files[`xl/media/img${i}.png`] = "x";
    expect(refusal(() => prepareZip(zipOf(files)))).toEqual({
      code: "too_large",
      details: { limit: "entries" },
    });
  });

  it("refuses an archive that is not a workbook (and xlsb, ods)", () => {
    const archives: Record<string, string>[] = [
      { "hello.txt": "hallo" },
      { "xl/workbook.bin": "binary", "[Content_Types].xml": "<Types/>" },
      {
        mimetype: "application/vnd.oasis.opendocument.spreadsheet",
        "content.xml": "<doc/>",
      },
    ];
    for (const files of archives) {
      expect(refusal(() => prepareZip(zipOf(files))).code).toBe(
        "unsupported_type",
      );
    }
  });

  it("refuses encrypted entries, unknown methods, duplicate names, bad checksums, ZIP64 and a cut archive", () => {
    const encrypted = xlsxBytes(sheet);
    const flags = centralOf(encrypted, "xl/workbook.xml") + 8;
    setU16(encrypted, flags, encrypted[flags]! | 1);
    expect(refusal(() => prepareZip(encrypted)).code).toBe("encrypted");

    const method = xlsxBytes(sheet);
    setU16(method, centralOf(method, "xl/workbook.xml") + 10, 12);
    expect(refusal(() => prepareZip(method)).code).toBe("unreadable");

    const stored = zipOf(partsOf(xlsxBytes(sheet)), 0);
    const crc = centralOf(stored, "xl/workbook.xml") + 16;
    setU32(stored, crc, u32(stored, crc) ^ 1);
    expect(refusal(() => prepareZip(stored)).code).toBe("unreadable");

    const zip64 = xlsxBytes(sheet);
    setU16(zip64, eocdOf(zip64) + 10, 0xffff);
    expect(refusal(() => prepareZip(zip64)).code).toBe("unreadable");

    const whole = xlsxBytes(sheet);
    expect(
      refusal(() => prepareZip(whole.subarray(0, whole.length >> 1))).code,
    ).toBe("unreadable");

    const twice = zipOf({
      "xl/workbook.xml": "<workbook/>",
      "xl/a.xml": "<a/>",
      "xl/b.xml": "<b/>",
    });
    const second = centralOf(twice, "xl/b.xml") + 46;
    twice.set(new TextEncoder().encode("xl/a.xml"), second);
    expect(refusal(() => prepareZip(twice)).code).toBe("unreadable");
  });
});

const END = 0xfffffffe;

const NS = SHEET_NS;
const ROWS = `<row r="1"><c r="A1" t="inlineStr"><is><t>Datum</t></is></c><c r="B1" t="inlineStr"><is><t>Betrag</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>2024-01-02</t></is></c><c r="B2"><v>5</v></c></row>`;
const worksheet = (body: string, root = `<worksheet xmlns="${NS}">`) =>
  `<?xml version="1.0" encoding="UTF-8"?>${root}${body}</worksheet>`;
const one = (xml: string, parts: Parameters<typeof handmadeXlsx>[1] = {}) =>
  handmadeXlsx([{ name: "Kosten", xml }], parts);
const cellsOf = (bytes: Uint8Array) => readXlsx(bytes).rows.map((r) => r.cells);

describe("the rebuilt worksheet: nothing of the upload's markup reaches SheetJS", () => {
  it("refuses the three files that brought back a hyperlink over the whole sheet", () => {
    const link = `<hyperlink ref='A1:XFD1048576' location='x'>`;
    const files = [
      // a: another prefix on the close tag; SheetJS ended sheetData there and read the rest as the sheet's tail.
      worksheet(
        `<sheetData>${ROWS}</x:sheetData><hyperlinks><hyperlink ref="A1:XFD1048576" location="Kosten!A1"/></hyperlinks></sheetData>`,
      ),
      // b: markup inside an attribute of the root, which SheetJS's patterns cannot see across.
      worksheet(
        `<sheetData>${ROWS}</sheetData>`,
        `<worksheet xmlns="${NS}" a="<sheetData></sheetData>${link}">`,
      ),
      // c: markup inside an attribute of sheetData.
      worksheet(`<sheetData a="</sheetData>${link}">${ROWS}</sheetData>`),
    ];
    for (const xml of files) {
      const bytes = one(xml);
      expect(bytes.length).toBeLessThan(2048);
      expect(refusal(() => prepareZip(bytes)).code).toBe("unreadable");
    }
  });

  it("reads the real sheetData, not one inside a comment, a CDATA section or a processing instruction", () => {
    const decoy = `<sheetData><row r="9"><c r="A9"><v>666</v></c></row></sheetData><hyperlinks><hyperlink ref="A1:XFD1048576" location="x"/></hyperlinks>`;
    const xml = worksheet(
      `<!-- ${decoy} --><?decoy ${decoy} ?><sheetPr><tabColor rgb="FF0000"/></sheetPr><sheetData >${ROWS}</sheetData ><extLst><![CDATA[${decoy}]]></extLst>`,
    );
    expect(cellsOf(one(xml))).toEqual([
      ["Datum", "Betrag"],
      ["2024-01-02", 5],
    ]);
    const rebuilt = new TextDecoder().decode(
      partsOf(prepareZip(one(xml)).bytes)["xl/worksheets/sheet1.xml"],
    );
    expect(rebuilt).not.toMatch(
      /hyperlink|666|sheetPr|extLst|<!--|CDATA|<\?decoy/,
    );
    // Only elements the importer writes itself.
    expect(
      new Set([...rebuilt.matchAll(/<\/?([\w:]+)/g)].map((m) => m[1])),
    ).toEqual(new Set(["worksheet", "sheetData", "row", "c", "v", "is", "t"]));
  });

  it("writes every value itself: entities, CDATA, prefixes and rich text come out as plain escaped text", () => {
    const xml = worksheet(
      `<x:sheetData><x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:r><x:t>a &amp; </x:t></x:r><x:rPh><x:t>ignored</x:t></x:rPh><x:r><x:t><![CDATA[<b>]]></x:t></x:r></x:is></x:c><x:c r="B1" t="str"><x:v>&lt;/sheetData&gt;</x:v></x:c><x:c r="C1"><x:v>1&#46;5</x:v></x:c><x:c r="D1" t="b"><x:v>true</x:v></x:c></x:row></x:sheetData>`,
      `<x:worksheet xmlns:x="${NS}">`,
    ).replace("</worksheet>", "</x:worksheet>");
    expect(cellsOf(one(xml))).toEqual([["a & <b>", "</sheetData>", 1.5, true]]);
  });

  it("takes the calendar date of an ISO date cell as written, whatever its time and offset", () => {
    const xml = worksheet(
      `<sheetData><row r="1"><c r="A1" t="d"><v>2024-03-15T00:30:00+02:00</v></c><c r="B1" t="d"><v>2024-03-15T23:59:59-11:00</v></c><c r="C1" t="d"><v>2024-03-15</v></c><c r="D1" t="d"><v>morgen</v></c></row></sheetData>`,
    );
    expect(cellsOf(one(xml))).toEqual([
      ["2024-03-15", "2024-03-15", "2024-03-15", { error: true }],
    ]);
  });

  it("refuses two sheets whose names differ only in case, or only as SheetJS would read them", () => {
    const xml = worksheet(`<sheetData>${ROWS}</sheetData>`);
    for (const [a, b] of [
      ["Kosten", "KOSTEN"],
      ["A", "_x0041_"],
    ]) {
      const bytes = handmadeXlsx([
        { name: a!, xml },
        { name: b!, xml },
      ]);
      expect(refusal(() => prepareZip(bytes)).code).toBe("unreadable");
    }
    expect(
      refusal(() => prepareZip(handmadeXlsx([{ name: "", xml }]))).code,
    ).toBe("unreadable");
  });

  it("keeps the real sheet names, characters SheetJS would read otherwise included", () => {
    const xml = worksheet(`<sheetData>${ROWS}</sheetData>`);
    const bytes = handmadeXlsx([
      { name: "Kosten & <mehr>", xml },
      { name: "Alt", xml, state: "veryHidden" },
    ]);
    expect(readXlsx(bytes).sheets).toEqual([
      { name: "Kosten & <mehr>", hidden: false, rows: 2 },
      { name: "Alt", hidden: true, rows: 2 },
    ]);
    expect(readXlsx(bytes, "alt").sheet).toBe("Alt");
  });

  it("refuses a second sheetData, a row number or cell reference out of range", () => {
    for (const body of [
      `<sheetData>${ROWS}</sheetData><sheetData/>`,
      `<sheetData><row r="1048577"><c><v>1</v></c></row></sheetData>`,
      `<sheetData><row r="x"><c><v>1</v></c></row></sheetData>`,
      `<sheetData><row><c r="XFE1"><v>1</v></c></row></sheetData>`,
      `<sheetData><row><c r="a1"><v>1</v></c></row></sheetData>`,
    ]) {
      expect([
        body,
        refusal(() => prepareZip(one(worksheet(body)))).code,
      ]).toEqual([body, "unreadable"]);
    }
  });

  it("places cells without a reference after the one before, rows without a number after the row before", () => {
    const xml = worksheet(
      `<sheetData><row><c><v>1</v></c><c r="C1"><v>3</v></c><c><v>4</v></c></row><row r="3"><c><v>5</v></c></row><row><c r="B4"><v>6</v></c></row></sheetData>`,
    );
    expect(readXlsx(one(xml)).rows).toEqual([
      { r: 0, cells: [1, null, 3, 4] },
      { r: 2, cells: [5] },
      { r: 3, cells: [null, 6] },
    ]);
  });

  it("keeps one value right of the 64 columns per row, so the row is still refused, and SheetJS never builds wide rows", () => {
    const wide = worksheet(
      `<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="XFD1" t="inlineStr"><is><t> </t></is></c></row><row r="2"><c r="A2"><v>2</v></c><c r="CV2" t="inlineStr"><is><t></t></is></c><c r="XFC2"><v>7</v></c><c r="XFD2"><v>8</v></c></row></sheetData>`,
    );
    expect(refusal(() => readXlsx(one(wide)))).toMatchObject({
      code: "too_many_columns",
      details: { limit: 64, row: 2, sheet: "Kosten" },
    });
    const rebuilt = new TextDecoder().decode(
      partsOf(prepareZip(one(wide)).bytes)["xl/worksheets/sheet1.xml"],
    );
    expect(rebuilt).toContain('<c r="BM2"><v>7</v></c>');
    expect(rebuilt).not.toMatch(/XFD|XFC|CV2|BM1/);
  });

  it("answers an error for a shared string that does not exist, and reads phonetic runs out of shared strings", () => {
    const strings = `<sst xmlns="${NS}"><si><t>Brot</t></si><si><r><t>Mil</t></r><rPh sb="0" eb="1"><t>みるく</t></rPh><r><rPr><b/></rPr><t>ch</t></r></si><si/></sst>`;
    const xml = worksheet(
      `<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>-1</v></c></row></sheetData>`,
    );
    expect(cellsOf(one(xml, { strings }))).toEqual([
      ["Brot", "Milch", null, { error: true }, { error: true }],
    ]);
  });

  it("refuses shared strings, number formats or cell formats beyond their caps, counted the way they are read", () => {
    const xml = worksheet(`<sheetData>${ROWS}</sheetData>`);
    expect(
      refusal(() =>
        prepareZip(
          one(xml, {
            strings: `<sst xmlns="${NS}">${"<si><t/></si>".repeat(100_001)}</sst>`,
          }),
        ),
      ),
    ).toEqual({ code: "too_large", details: { limit: "strings" } });
    // Close tags alone are no strings: SheetJS counted 3.3 million of them in 25 KB.
    expect(
      refusal(() =>
        prepareZip(one(xml, { strings: `<sst>${"</si>".repeat(10)}</sst>` })),
      ).code,
    ).toBe("unreadable");
    expect(
      refusal(() =>
        prepareZip(
          one(xml, {
            styles: `<styleSheet xmlns="${NS}"><cellXfs>${"<xf/>".repeat(65_537)}</cellXfs></styleSheet>`,
          }),
        ),
      ),
    ).toEqual({ code: "too_large", details: { limit: "styles" } });
  });

  it("reads any part in time proportional to its size: 16 MiB of what made the old scanner quadratic", () => {
    const size = 16 * 1024 * 1024 - 1024;
    const bodies = [
      "<".repeat(size),
      `<sheetData>${"<".repeat(size)}`,
      `<sheetData>${"<c".repeat(size / 2)}`,
      `<sheetData>${"<!--".repeat(size / 4)}`,
      `<sheetData>${'<row r="1" a="'.repeat(size / 14)}`,
      `<sheetData><row r="1">${"<c><v>1</v></c>".repeat(size / 16)}</row></sheetData>`,
    ];
    const read = (bytes: Uint8Array) => () => {
      try {
        prepareZip(bytes);
      } catch (err) {
        if (!(err instanceof CostImportError)) throw err;
      }
    };
    // A legitimate sheet of the same size (ten text cells a row, within the cell cap): the work every hostile part must
    // stay near.
    const cell = `<c t="inlineStr"><is><t>${"x".repeat(100)}</t></is></c>`;
    const plain = one(
      `<worksheet xmlns="${NS}"><sheetData>${`<row>${cell.repeat(10)}</row>`.repeat(Math.floor(size / (cell.length * 10 + 11)))}</sheetData></worksheet>`,
    );
    const budget = budgetFrom(read(plain), 3, 200);
    for (const body of bodies) {
      const bytes = one(`<worksheet xmlns="${NS}">${body}</worksheet>`);
      expect(bytes.length).toBeLessThan(5 * 1024 * 1024);
      expect(msOf(read(bytes)), body.slice(0, 24)).toBeLessThan(budget);
    }
  }, 60_000);

  it("writes numbers in their canonical form and anything else in a numeric cell as an error", () => {
    const xml = worksheet(
      `<sheetData><row r="1"><c r="A1"><v>12abc</v></c><c r="B1"><v> 1e3 </v></c><c r="C1"><v>-0.50</v></c><c r="D1"><v>Infinity</v></c><c r="E1"><v>0x1A</v></c><c r="F1"><v>1e999</v></c><c r="G1" t="s"><v>0x0</v></c><c r="H1"><v>.5</v></c></row></sheetData>`,
    );
    expect(
      cellsOf(
        one(xml, { strings: `<sst xmlns="${NS}"><si><t>a</t></si></sst>` }),
      ),
    ).toEqual([
      [
        { error: true },
        1000,
        -0.5,
        { error: true },
        { error: true },
        { error: true },
        { error: true },
        0.5,
      ],
    ]);
  });

  it("refuses rows and cells out of order (two cells in one place among them), a row counted past the last one, and a cell counted past column XFD", () => {
    for (const body of [
      `<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row></sheetData>`,
      `<sheetData><row r="1"><c r="B1"><v>1</v></c></row><row r="2"><c r="B1"><v>2</v></c></row></sheetData>`,
      `<sheetData><row r="1048576"><c><v>1</v></c></row><row><c><v>2</v></c></row></sheetData>`,
      `<sheetData><row r="1"><c r="XFD1"><v>1</v></c><c><v>2</v></c></row></sheetData>`,
      // Out of order, with or without values: Excel and LibreOffice write rows and cells in ascending order.
      `<sheetData><row r="2"><c r="A2"><v>1</v></c></row><row r="1"><c r="A1"><v>2</v></c></row></sheetData>`,
      `<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="1"/></sheetData>`,
      `<sheetData><row r="3"/><row r="2"/></sheetData>`,
      `<sheetData><row r="1"><c r="B1"><v>1</v></c><c r="A1"><v>2</v></c></row></sheetData>`,
      `<sheetData><row r="1"><c r="B1"/><c r="A1"/></row></sheetData>`,
      `<sheetData><row r="1"><c/><c/><c r="B1"/></row></sheetData>`,
      `<sheetData><row r="2"><c r="A2"/></row><row r="3"><c r="A1"/></row></sheetData>`,
    ]) {
      expect([
        body,
        refusal(() => prepareZip(one(worksheet(body)))).code,
      ]).toEqual([body, "unreadable"]);
    }
  });

  it("reads only elements of the spreadsheet namespaces: other namespaces are not cells", () => {
    const xml = worksheet(
      `<sheetData><row r="1"><c r="A1"><v>1</v></c><x14:c xmlns:x14="urn:example:other" r="B1"><v>2</v></x14:c><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="x"><c r="C1"><v>3</v></c></mc:Choice></mc:AlternateContent></row><other:row xmlns:other="urn:example:other" r="2"><c r="A2"><v>9</v></c></other:row></sheetData>`,
    );
    expect(cellsOf(one(xml))).toEqual([[1]]);
    // Strict OOXML is read like the transitional namespace.
    const strict = `<?xml version="1.0"?><worksheet xmlns="http://purl.oclc.org/ooxml/spreadsheetml/main"><sheetData><row r="1"><c r="A1"><v>5</v></c></row></sheetData></worksheet>`;
    expect(cellsOf(one(strict))).toEqual([[5]]);
    // A part in no namespace at all is no worksheet.
    expect(
      refusal(() =>
        prepareZip(
          one(
            `<worksheet><sheetData><row><c><v>1</v></c></row></sheetData></worksheet>`,
          ),
        ),
      ).code,
    ).toBe("unreadable");
  });

  it("marks the rows hidden in the workbook (by hand or by a filter)", () => {
    const xml = worksheet(
      `<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2" hidden="1"><c r="A2"><v>2</v></c></row><row r="3" hidden="true"><c r="A3"><v>3</v></c></row><row r="4" hidden="0"><c r="A4"><v>4</v></c></row></sheetData>`,
    );
    expect(
      readXlsx(one(xml)).rows.map((r) => [r.r, r.hidden ?? false]),
    ).toEqual([
      [0, false],
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  it("counts what it writes: text that escaping would inflate is cut, and more than the budget is refused", () => {
    const quotes = one(
      worksheet(
        `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${'"'.repeat(100_000)}</t></is></c></row></sheetData>`,
      ),
    );
    const rebuilt = new TextDecoder().decode(
      partsOf(prepareZip(quotes).bytes)["xl/worksheets/sheet1.xml"],
    );
    expect(rebuilt).not.toContain("&quot;");
    expect(rebuilt.length).toBeLessThan(30_000);
    expect(readXlsx(quotes).rows[0]!.cells[0]).toHaveLength(4000);
    // 450'000 cells of 60 characters each are 27 million characters to write: over the budget.
    const many = one(
      worksheet(
        `<sheetData>${Array.from(
          { length: 7_000 },
          (_, i) =>
            `<row r="${i + 1}">${`<c t="inlineStr"><is><t>${"x".repeat(25)}</t></is></c>`.repeat(64)}</row>`,
        ).join("")}</sheetData>`,
      ),
    );
    expect(refusal(() => prepareZip(many))).toEqual({
      code: "too_large",
      details: { limit: "unzipped" },
    });
  });

  it("tells dates and percentages by the rewritten number formats", () => {
    const styles = `<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/></numFmts><fonts/><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"><alignment/></xf><xf numFmtId="10"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
    const xml = worksheet(
      `<sheetData><row r="1"><c r="A1" s="1"><v>45000</v></c><c r="B1" s="2"><v>0.5</v></c><c r="C1" s="3"><v>45001</v></c><c r="D1" s="9"><v>7</v></c></row></sheetData>`,
    );
    expect(cellsOf(one(xml, { styles }))).toEqual([
      [{ serial: 45000 }, { percent: 0.5 }, { serial: 45001 }, 7],
    ]);
  });
});

describe("compound files", () => {
  it("gives the entries of a workbook SheetJS wrote the paths SheetJS gives them", () => {
    const bytes = xlsBytes(sheet);
    expect(checkCfb(bytes).paths).toEqual(
      (
        XLSX.CFB.read(bytes, { type: "array" } as never) as {
          FullPaths: string[];
        }
      ).FullPaths,
    );
  });

  it("passes a well-formed file with a large stream in one chain", () => {
    const fat: Record<number, number> = { 1: END };
    for (let i = 2; i < 12; i++) fat[i] = i + 1;
    fat[12] = END;
    const bytes = compoundFile({
      count: 20,
      fat,
      dirStart: 1,
      entries: [
        { name: "Root Entry", type: 5, start: END, size: 0 },
        { name: "Workbook", type: 2, start: 2, size: 5000 },
      ],
    });
    expect(checkCfb(bytes).paths).toEqual([
      "Root Entry/",
      "Root Entry/Workbook",
      "/",
      "/",
    ]);
  });

  it("refuses a stream whose chain starts inside another chain and loops (SheetJS would grow its arrays without end)", () => {
    const bytes = compoundFile({
      count: 20,
      fat: { 1: END, 2: 3, 3: 4, 4: 3 },
      dirStart: 1,
      entries: [
        { name: "Root Entry", type: 5, start: END, size: 0 },
        { name: "Workbook", type: 2, start: 3, size: 5000 },
      ],
    });
    expect(refusal(() => checkCfb(bytes)).code).toBe("unreadable");
  });

  it("refuses chains that run into each other (SheetJS would copy them again for every start: quadratic memory)", () => {
    const fat: Record<number, number> = { 5: END, 6: END };
    for (let i = 7; i < 600; i++) fat[i] = i - 1;
    const bytes = compoundFile({
      count: 600,
      fat,
      dirStart: 5,
      entries: [{ name: "Root Entry", type: 5, start: END, size: 0 }],
    });
    expect(refusal(() => checkCfb(bytes)).code).toBe("unreadable");
  });

  it("refuses a directory whose root has a sibling (the reviewer's 3.5 KB file: SheetJS's path builder loops)", () => {
    const bytes = compoundFile({
      count: 11,
      fat: { 1: END, 2: END },
      dirStart: 1,
      entries: [
        {
          name: "Root Entry",
          type: 5,
          start: END,
          size: 0,
          links: [1, -1, 2],
        },
        { name: "Workbook", type: 2, start: 2, size: 100, links: [0, -1, -1] },
        {
          name: "\u0001Sh33tJ5",
          type: 2,
          start: END,
          size: 0,
          links: [-1, -1, 0],
        },
      ],
    });
    expect(bytes.length).toBeLessThan(8192);
    expect(refusal(() => checkCfb(bytes)).code).toBe("unreadable");
  });

  it("hands SheetJS's workbook reader a compound file of the one stream SheetJS's own lookup picks, nothing else", () => {
    const streamsOf = (bytes: Uint8Array) =>
      (
        XLSX.CFB.read(bytes, { type: "array" } as never) as {
          FullPaths: string[];
          FileIndex: { type: number }[];
        }
      ).FullPaths.filter((_, i, all) => !all[i]!.endsWith("/"));
    const file = xlsWithStreams(sheet, {
      "\u0005SummaryInformation": propertySetClaiming(0xffffffff),
      "\u0005DocumentSummaryInformation": propertySetClaiming(0xffffffff),
      "\u0001CompObj": new Uint8Array(64).fill(0xff),
      PerfectOffice_MAIN: new Uint8Array(64).fill(1),
      "Sub/NativeContent_MAIN": new Uint8Array(64).fill(1),
      MN0: new Uint8Array(64).fill(1),
    });
    const rebuilt = rebuildXls(file);
    expect(streamsOf(rebuilt).filter((p) => !p.includes("Sh33tJ5"))).toEqual([
      "Root Entry/Workbook",
    ]);
    expect(readWorkbook(rebuilt, "xls").rows[1]!.cells).toEqual([
      "2024-03-15",
      "Brot",
      4.5,
    ]);
    expect(parseFile({ bytes: file }).rows).toHaveLength(2);
  });

  it("refuses what SheetJS's lookup finds when it is no stream with content, and a file without a workbook stream", () => {
    const fat: Record<number, number> = { 1: END };
    for (let i = 2; i < 12; i++) fat[i] = i + 1;
    fat[12] = END;
    const file = (entries: Parameters<typeof compoundFile>[0]["entries"]) =>
      compoundFile({ count: 20, fat, dirStart: 1, entries });
    const root = (name = "Root Entry", child = 1) => ({
      name,
      type: 5,
      start: END,
      size: 0,
      links: [-1, -1, child] as [number, number, number],
    });
    const stream = (name: string, right = -1, extra = {}) => ({
      name,
      type: 2,
      start: 2,
      size: 5000,
      links: [-1, right, -1] as [number, number, number],
      ...extra,
    });
    // A storage named Workbook: SheetJS's lookup finds no workbook stream and would read the Quattro Pro stream instead.
    expect(
      refusal(() =>
        rebuildXls(
          file([
            root(),
            { ...stream("Workbook", 2), type: 1, start: END, size: 0 },
            stream("PerfectOffice_MAIN"),
          ]),
        ),
      ).code,
    ).toBe("unsupported_type");
    // Odd name lengths: to SheetJS these are `WorkbookX` and `PerfectOffice_MAIN`, so there is no workbook stream.
    expect(
      refusal(() =>
        rebuildXls(
          file([
            root(),
            stream("WorkbookX", 2, { nameLength: 17 }),
            stream("PerfectOffice_MAIN", -1, { nameLength: 35 }),
          ]),
        ),
      ).code,
    ).toBe("unsupported_type");
    // A name with a slash that SheetJS's lookup takes for the root's Workbook, before the real one: it has no content.
    expect(
      refusal(() =>
        rebuildXls(
          file([
            root("R", 2),
            { ...stream("R/Workbook"), start: END, size: 0 },
            stream("Workbook", 3),
            stream("x/PerfectOffice_MAIN"),
          ]),
        ),
      ).code,
    ).toBe("unreadable");
    expect(
      refusal(() => rebuildXls(file([root(), stream("Other")]))).code,
    ).toBe("unsupported_type");
    expect(
      refusal(() =>
        rebuildXls(
          file([root(), { ...stream("Workbook"), start: END, size: 0 }]),
        ),
      ).code,
    ).toBe("unreadable");
    // `BOOK` is SheetJS's `/Book`: found, and handed on alone.
    expect(rebuildXls(file([root(), stream("BOOK")])).length).toBeGreaterThan(
      0,
    );
  });

  it("refuses a DIFAT chain that points at itself", () => {
    const bytes = compoundFile({
      count: 20,
      fat: { 1: END, 5: 0xfffffffc },
      dirStart: 1,
      entries: [{ name: "Root Entry", type: 5, start: END, size: 0 }],
      difat: { start: 5, count: 1_000_000, self: true },
    });
    expect(refusal(() => checkCfb(bytes)).code).toBe("unreadable");
  });
});

/** A legacy workbook whose Workbook stream carries a FILEPASS record: Excel's "password to open". */
function passwordProtectedXls(): Uint8Array {
  const cfb = XLSX.CFB.read(xlsBytes(sheet), { type: "array" } as never);
  const entry = XLSX.CFB.find(cfb, "/Workbook")!;
  const stream = Uint8Array.from(entry.content as ArrayLike<number>);
  const bofLength = stream[2]! | (stream[3]! << 8);
  const cut = 4 + bofLength;
  // FILEPASS (0x002F), XOR obfuscation: wEncryptionType 0, key, verifier.
  const filePass = Uint8Array.from([
    0x2f, 0x00, 0x06, 0x00, 0, 0, 0x12, 0x34, 0x56, 0x78,
  ]);
  const patched = new Uint8Array(stream.length + filePass.length);
  patched.set(stream.subarray(0, cut), 0);
  patched.set(filePass, cut);
  patched.set(stream.subarray(cut), cut + filePass.length);
  entry.content = patched as never;
  entry.size = patched.length;
  return new Uint8Array(
    XLSX.CFB.write(cfb, { type: "array" } as never) as ArrayBuffer,
  );
}

/** What Excel writes for a password protected xlsx: a compound file holding the encrypted package. */
function encryptedXlsx(): Uint8Array {
  const cfb = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(cfb, "EncryptionInfo", new Uint8Array(64));
  XLSX.CFB.utils.cfb_add(cfb, "EncryptedPackage", new Uint8Array(8192));
  return new Uint8Array(
    XLSX.CFB.write(cfb, { type: "array" } as never) as ArrayBuffer,
  );
}

describe("parseFile refuses what it does not read", () => {
  const html = new TextEncoder().encode(
    "<!DOCTYPE html><html><body><table><tr><td>Datum</td><td>Betrag</td></tr></table></body></html>",
  );
  it.each([
    ["HTML renamed to .xls", html, "unsupported_type"],
    [
      "an XML spreadsheet",
      new TextEncoder().encode('<?xml version="1.0"?><Workbook/>'),
      "unsupported_type",
    ],
    [
      "a PDF",
      new TextEncoder().encode("%PDF-1.4\n%âã\n1 0 obj"),
      "unsupported_type",
    ],
    [
      "binary data",
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]),
      "unsupported_type",
    ],
    [
      "an RTF document",
      new TextEncoder().encode("{\\rtf1\\ansi hallo}"),
      "unsupported_type",
    ],
    [
      "a web page saved as .xls",
      new TextEncoder().encode(
        "MIME-Version: 1.0\r\nContent-Type: multipart/related",
      ),
      "unsupported_type",
    ],
    ["a password protected xlsx", encryptedXlsx(), "encrypted"],
    ["a password protected xls", passwordProtectedXls(), "encrypted"],
    [
      "a compound file that is no workbook",
      (() => {
        const cfb = XLSX.CFB.utils.cfb_new();
        XLSX.CFB.utils.cfb_add(cfb, "WordDocument", new Uint8Array(5000));
        return new Uint8Array(
          XLSX.CFB.write(cfb, { type: "array" } as never) as ArrayBuffer,
        );
      })(),
      "unsupported_type",
    ],
  ])("%s", (_name, bytes, code) => {
    expect(refusal(() => parseFile({ bytes })).code).toBe(code);
  });
});
