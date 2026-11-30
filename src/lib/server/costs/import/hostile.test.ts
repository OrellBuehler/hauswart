import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SHEET_NS,
  compoundFile,
  handmadeXlsx,
  partsOf,
  xlsxBytes,
  zipOf,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { CostImportError } from "./errors";
import { IMPORT_LIMITS } from "./limits";
import { parseIsolated, type ParseStats } from "./runner";

/*
 * Files built to make SheetJS allocate without bound, each through the real parser process. Every one must end in a
 * clear answer, quickly, while the parser's memory stays far below its budget: the checks in front of SheetJS refuse or
 * defuse them, the watchdog is only the last line.
 */

const MiB = 1024 * 1024;
/** What a refused or defused hostile file may cost the parser at most (a bare parser takes 40-50 MiB). */
const HOSTILE_BUDGET_KB = (160 * MiB) / 1024;
const measured = existsSync("/proc/self/status");

async function parse(bytes: Uint8Array) {
  let stats: ParseStats = { ms: 0, peakRssKb: null };
  const onStats = (s: ParseStats) => {
    stats = s;
  };
  try {
    const { file } = await parseIsolated({ bytes }, { onStats });
    return { code: "ok", details: undefined, file, stats };
  } catch (err) {
    if (!(err instanceof CostImportError)) throw err;
    return {
      code: err.code as string,
      details: err.details,
      file: null,
      stats,
    };
  }
}

/** Every hostile file stays far below the budget; where /proc is missing there is nothing to measure. */
function cheap(stats: ParseStats) {
  if (measured) expect(stats.peakRssKb).toBeLessThan(HOSTILE_BUDGET_KB);
}

const WORKBOOK = (sheets: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets}</sheets></workbook>`;
const RELS = (rels: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`;
const WS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const SST =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings";
const STY =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const SHEET = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Datum</t></is></c><c r="B1" t="inlineStr"><is><t>Betrag</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>2024-01-02</t></is></c><c r="B2"><v>5</v></c></row></sheetData></worksheet>`;

/** A minimal xlsx by hand, with whatever parts a test adds or replaces. */
function handmade(extra: Record<string, string> = {}): Uint8Array {
  return zipOf({
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "xl/workbook.xml": WORKBOOK(
      '<sheet name="Daten" sheetId="1" r:id="rId1"/>',
    ),
    "xl/_rels/workbook.xml.rels": RELS(
      `<Relationship Id="rId1" Type="${WS}" Target="worksheets/sheet1.xml"/>`,
    ),
    "xl/worksheets/sheet1.xml": SHEET,
    ...extra,
  });
}

const ROWS = `<row r="1"><c r="A1" t="inlineStr"><is><t>Datum</t></is></c><c r="B1" t="inlineStr"><is><t>Betrag</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>2024-01-02</t></is></c><c r="B2"><v>5</v></c></row>`;
const LINK = `<hyperlink ref='A1:XFD1048576' location='x'>`;
const sheetOf = (body: string, root = `<worksheet xmlns="${SHEET_NS}">`) =>
  handmadeXlsx([
    { name: "Kosten", xml: `<?xml version="1.0"?>${root}${body}</worksheet>` },
  ]);

/** The files of the second review: each brought back SheetJS's hyperlink expansion over the whole sheet (509-543 MB). */
const REVIEW_TWO = {
  "close tag with another prefix": () =>
    sheetOf(
      `<sheetData>${ROWS}</x:sheetData><hyperlinks><hyperlink ref="A1:XFD1048576" location="Kosten!A1"/></hyperlinks></sheetData>`,
    ),
  "markup in an attribute of the root": () =>
    sheetOf(
      `<sheetData>${ROWS}</sheetData>`,
      `<worksheet xmlns="${SHEET_NS}" a="<sheetData></sheetData>${LINK}">`,
    ),
  "markup in an attribute of sheetData": () =>
    sheetOf(`<sheetData a="</sheetData>${LINK}">${ROWS}</sheetData>`),
  "a directory whose root has a sibling (path builder loop)": () =>
    compoundFile({
      count: 11,
      fat: { 1: 0xfffffffe, 2: 0xfffffffe },
      dirStart: 1,
      entries: [
        {
          name: "Root Entry",
          type: 5,
          start: 0xfffffffe,
          size: 0,
          links: [1, -1, 2],
        },
        { name: "Workbook", type: 2, start: 2, size: 100, links: [0, -1, -1] },
        {
          name: "\u0001Sh33tJ5",
          type: 2,
          start: 0xfffffffe,
          size: 0,
          links: [-1, -1, 0],
        },
      ],
    }),
  "a storage named Workbook next to a Quattro Pro stream": () =>
    compoundFile({
      count: 11,
      fat: { 1: 0xfffffffe, 2: 0xfffffffe },
      dirStart: 1,
      entries: [
        { name: "Root Entry", type: 5, start: 0xfffffffe, size: 0 },
        {
          name: "Workbook",
          type: 1,
          start: 0xfffffffe,
          size: 0,
          links: [-1, 2, -1],
        },
        {
          name: "PerfectOffice_MAIN",
          type: 2,
          start: 2,
          size: 100,
          links: [-1, -1, -1],
        },
      ],
    }),
} as const;

describe("hostile files through the parser process", () => {
  it.each(Object.entries(REVIEW_TWO))(
    "the second review's %s: refused before SheetJS reads it, quickly and cheaply",
    async (_name, build) => {
      const bytes = build();
      expect(bytes.length).toBeLessThan(8192);
      const result = await parse(bytes);
      expect(["unreadable", "unsupported_type"]).toContain(result.code);
      expect(result.stats.ms).toBeLessThan(2000);
      cheap(result.stats);
    },
    30_000,
  );

  it("well-formed decoys in comments, CDATA and processing instructions: the real cells, nothing else", async () => {
    const decoy = `<sheetData><row r="9"><c r="A9"><v>666</v></c></row></sheetData><hyperlinks><hyperlink ref="A1:XFD1048576" location="x"/></hyperlinks><mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>`;
    const result = await parse(
      sheetOf(
        `<!-- ${decoy} --><?x ${decoy} ?><sheetData>${ROWS}</sheetData ><extLst><![CDATA[${decoy}]]></extLst>`,
      ),
    );
    expect(result.code).toBe("ok");
    expect(result.file?.rows.map((r) => r.cells)).toEqual([
      ["Datum", "Betrag"],
      ["2024-01-02", 5],
    ]);
    cheap(result.stats);
  }, 30_000);

  it("an OpenDocument package with an empty xl/workbook.xml: refused, SheetJS never takes the ods path", async () => {
    const ods = zipOf({
      "content.xml":
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet><table:table table:name="x"><table:table-row table:number-rows-repeated="1000000"><table:table-cell table:number-columns-repeated="16000" office:value-type="float" office:value="1"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>',
      "META-INF/manifest.xml": "<manifest:manifest/>",
      "styles.xml": "<office:document-styles/>",
      "xl/workbook.xml": "",
    });
    expect(ods.length).toBeLessThan(2048);
    const result = await parse(ods);
    expect(result.code).toBe("unreadable");
    expect(result.stats.ms).toBeLessThan(2000);
    // With a real workbook next to it the package is read as the workbook alone: the manifest is never handed on.
    const both = handmade({
      "content.xml": new TextDecoder().decode(partsOf(ods)["content.xml"]),
      "META-INF/manifest.xml": "<manifest:manifest/>",
    });
    const read = await parse(both);
    expect(read.code).toBe("ok");
    expect(read.file?.rows).toHaveLength(2);
    cheap(result.stats);
    cheap(read.stats);
  }, 30_000);

  it("a compound file whose directory links loop: refused before SheetJS walks it", async () => {
    const fat: Record<number, number> = { 1: 0xfffffffe, 2: 0xfffffffe };
    const cyclic = compoundFile({
      count: 11,
      fat,
      dirStart: 1,
      entries: [
        {
          name: "Root Entry",
          type: 5,
          start: 0xfffffffe,
          size: 0,
          links: [-1, -1, 0],
        },
        { name: "Workbook", type: 2, start: 2, size: 100, links: [0, -1, 1] },
        { name: "", type: 1, start: 0xfffffffe, size: 0, links: [-1, 2, 3] },
        { name: "", type: 1, start: 0xfffffffe, size: 0, links: [-1, 1, 0] },
        { name: "", type: 1, start: 0xfffffffe, size: 0, links: [1, 3, 2] },
      ],
    });
    expect(cyclic.length).toBeLessThan(8192);
    const result = await parse(cyclic);
    expect(result.code).toBe("unreadable");
    expect(result.stats.ms).toBeLessThan(2000);
    cheap(result.stats);
  }, 30_000);

  it("a hyperlink over the whole sheet: dropped with everything but the cells", async () => {
    const linked = handmade({
      "xl/worksheets/sheet1.xml": SHEET.replace(
        "</worksheet>",
        '<hyperlinks><hyperlink ref="A1:XFD1048576" location="x"/></hyperlinks><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells><dataValidations count="1"><dataValidation sqref="A1:XFD1048576"/></dataValidations><conditionalFormatting sqref="A1:XFD1048576"/><autoFilter ref="A1:XFD1048576"/></worksheet>',
      ),
    });
    expect(linked.length).toBeLessThan(2048);
    const result = await parse(linked);
    expect(result.code).toBe("ok");
    expect(result.file?.rows).toHaveLength(2);
    expect(result.stats.ms).toBeLessThan(2000);
    cheap(result.stats);
  }, 30_000);

  it("a shared string table of millions of empty strings: refused by count", async () => {
    const strings = handmade({
      "xl/_rels/workbook.xml.rels": RELS(
        `<Relationship Id="rId1" Type="${WS}" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${SST}" Target="sharedStrings.xml"/>`,
      ),
      "xl/sharedStrings.xml": `<sst>${"<si/>".repeat(3_000_000)}</sst>`,
    });
    expect(strings.length).toBeLessThan(100_000);
    const result = await parse(strings);
    expect(result).toMatchObject({
      code: "too_large",
      details: { limit: "strings" },
    });
    expect(result.stats.ms).toBeLessThan(3000);
    cheap(result.stats);
  }, 30_000);

  it("thousands of sheets in one part: refused", async () => {
    const tags = Array.from(
      { length: 2000 },
      (_, i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId1"/>`,
    ).join("");
    const many = handmade({ "xl/workbook.xml": WORKBOOK(tags) });
    const listed = await parse(many);
    expect(listed).toMatchObject({
      code: "too_large",
      details: { limit: "sheets" },
    });
    cheap(listed.stats);
    const three = handmade({
      "xl/workbook.xml": WORKBOOK(
        tags.split("/>").slice(0, 3).join("/>") + "/>",
      ),
    });
    const shared = await parse(three);
    expect(shared).toMatchObject({ code: "unreadable" });
    cheap(shared.stats);
    const rels = Array.from(
      { length: 60 },
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="${WS}" Target="worksheets/sheet${i + 1}.xml"/>`,
    ).join("");
    const sheets = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [
        `xl/worksheets/sheet${i + 1}.xml`,
        SHEET,
      ]),
    );
    const sixty = handmade({
      "xl/workbook.xml": WORKBOOK(
        Array.from(
          { length: 60 },
          (_, i) =>
            `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
        ).join(""),
      ),
      "xl/_rels/workbook.xml.rels": RELS(rels),
      ...sheets,
    });
    expect(await parse(sixty)).toMatchObject({
      code: "too_large",
      details: { limit: "sheets" },
    });
  }, 30_000);

  it("styles with a hundred thousand cell formats: refused; defined names: dropped", async () => {
    const styles = handmade({
      "xl/_rels/workbook.xml.rels": RELS(
        `<Relationship Id="rId1" Type="${WS}" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Type="${STY}" Target="styles.xml"/>`,
      ),
      "xl/styles.xml": `<styleSheet><cellXfs>${"<xf/>".repeat(100_000)}</cellXfs></styleSheet>`,
    });
    const formats = await parse(styles);
    expect(formats).toMatchObject({
      code: "too_large",
      details: { limit: "styles" },
    });
    cheap(formats.stats);
    const names = handmade({
      "xl/workbook.xml": WORKBOOK(
        '<sheet name="Daten" sheetId="1" r:id="rId1"/>',
      ).replace(
        "</workbook>",
        `<definedNames>${Array.from(
          { length: 50_000 },
          (_, i) =>
            `<definedName name="n${i}">Daten!$A$1:$XFD$1048576</definedName>`,
        ).join("")}</definedNames></workbook>`,
      ),
    });
    const result = await parse(names);
    expect(result.code).toBe("ok");
    cheap(result.stats);
  }, 30_000);

  it.runIf(measured)(
    "the largest legitimate workbook the caps allow parses within the timeout and below the memory budget",
    async () => {
      // 5000 rows of 64 columns, 18 of them distinct long text in the shared string table: about 18 MiB of XML.
      const rows: (string | number)[][] = [
        [
          "Datum",
          "Titel",
          "Betrag",
          ...Array.from({ length: 61 }, (_, i) => `S${i}`),
        ],
      ];
      for (let i = 0; i < 5_000; i++) {
        rows.push([
          "2025-01-02",
          `T${i}`,
          i,
          ...Array.from({ length: 61 }, (_, j) =>
            j < 18
              ? `Notiz ${i} ${j} ein deutlich längerer Text mit noch mehr Wörtern darin, ganz am Ende`
              : i * j,
          ),
        ]);
      }
      const bytes = xlsxBytes([{ name: "Daten", rows }], {
        sharedStrings: true,
      });
      expect(bytes.length).toBeLessThanOrEqual(IMPORT_LIMITS.fileBytes);
      const { file, stats } = await parseIsolated({ bytes });
      expect(file.rows).toHaveLength(5_001);
      expect(stats.ms).toBeLessThan(IMPORT_LIMITS.timeoutMs);
      expect(stats.peakRssKb).toBeLessThan(IMPORT_LIMITS.parserRssBytes / 1024);
      expect(stats.peakRssKb).toBeGreaterThan(100 * 1024);
    },
    60_000,
  );
});
