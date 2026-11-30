import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  compoundFile,
  csvBytes,
  partsOf,
  xlsBytes,
  xlsxBytes,
  zipOf,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { checkCfb } from "./cfb";
import { prepareZip, sniff } from "./container";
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
    const repacked = prepareZip(original);
    expect(new Set(methodsOf(repacked).values())).toEqual(new Set([0]));
    const parsed = readWorkbook(repacked, "xlsx");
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
    const repacked = prepareZip(withExtras);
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
    const parsed = readWorkbook(repacked, "xlsx");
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
    const eleven = `<worksheet>${" ".repeat(11 * 1024 * 1024)}</worksheet>`;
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
    expect(readWorkbook(prepareZip(unread), "xlsx").rows).toHaveLength(2);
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

describe("compound files", () => {
  it("lists the streams of a workbook SheetJS wrote", () => {
    const { streams } = checkCfb(xlsBytes(sheet));
    expect(streams.has("Workbook")).toBe(true);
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
    expect(checkCfb(bytes).streams).toEqual(
      new Set(["Root Entry", "Workbook"]),
    );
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
