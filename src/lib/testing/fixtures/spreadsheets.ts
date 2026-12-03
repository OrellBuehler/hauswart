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
  opts: { date1904?: boolean; sharedStrings?: boolean } = {},
): Uint8Array {
  const out = XLSX.write(workbookOf(sheets, opts), {
    type: "array",
    bookType: "xlsx",
    compression: true,
    // Excel, LibreOffice and Google Sheets keep text in a shared string table; SheetJS writes it inline by default.
    bookSST: opts.sharedStrings ?? false,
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

/**
 * A legacy workbook whose Workbook stream holds `count` records of a type SheetJS does not know (0x7FFF, empty) after its
 * first BOF: SheetJS prints a line for each ("Missing Info for XLS Record").
 */
export function xlsWithUnknownRecords(
  sheets: readonly FixtureSheet[],
  count: number,
): Uint8Array {
  const cfb = XLSX.CFB.read(xlsBytes(sheets), { type: "array" } as never);
  const entry = XLSX.CFB.find(cfb, "/Workbook")!;
  const stream = Uint8Array.from(entry.content as ArrayLike<number>);
  const cut = 4 + (stream[2]! | (stream[3]! << 8));
  const extra = new Uint8Array(4 * count);
  for (let k = 0; k < count; k++) {
    extra[k * 4] = 0xff;
    extra[k * 4 + 1] = 0x7f;
  }
  const patched = new Uint8Array(stream.length + extra.length);
  patched.set(stream.subarray(0, cut), 0);
  patched.set(extra, cut);
  patched.set(stream.subarray(cut), cut + extra.length);
  entry.content = patched as never;
  entry.size = patched.length;
  return new Uint8Array(
    XLSX.CFB.write(cfb, { type: "array" } as never) as ArrayBuffer,
  );
}

/** A legacy workbook with further streams in its compound file (property sets, another program's streams, ...). */
export function xlsWithStreams(
  sheets: readonly FixtureSheet[],
  streams: Record<string, Uint8Array>,
): Uint8Array {
  const cfb = XLSX.CFB.read(xlsBytes(sheets), { type: "array" } as never);
  for (const [path, content] of Object.entries(streams)) {
    const existing = XLSX.CFB.find(cfb, path);
    if (existing) {
      existing.content = content as never;
      existing.size = content.length;
    } else {
      XLSX.CFB.utils.cfb_add(cfb, path, content);
    }
  }
  return new Uint8Array(
    XLSX.CFB.write(cfb, { type: "array" } as never) as ArrayBuffer,
  );
}

/**
 * A property set stream (MS-OLEPS) whose one property set claims `count` properties: SheetJS's `parse_PropertySet`
 * builds an array of that many before it reads one.
 */
export function propertySetClaiming(count: number): Uint8Array {
  const bytes = new Uint8Array(56);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0xfffe, true);
  view.setUint32(24, 1, true);
  view.setUint32(44, 48, true);
  view.setUint32(48, 8, true);
  view.setUint32(52, count >>> 0, true);
  return bytes;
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

export const SHEET_NS =
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/**
 * An xlsx written by hand: the worksheets as given (XML text, in order, by name), and optionally the shared strings and
 * the styles as given. For tests of what an importer does with parts no spreadsheet program would write.
 */
export function handmadeXlsx(
  sheets: { name: string; xml: string; state?: string }[],
  parts: { strings?: string; styles?: string; workbook?: string } = {},
): Uint8Array {
  const rels = sheets.map(
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  );
  if (parts.strings !== undefined) {
    rels.push(
      `<Relationship Id="rIdS" Type="${DOC_REL}/sharedStrings" Target="sharedStrings.xml"/>`,
    );
  }
  if (parts.styles !== undefined) {
    rels.push(
      `<Relationship Id="rIdY" Type="${DOC_REL}/styles" Target="styles.xml"/>`,
    );
  }
  const escape = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>${sheets
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPE}.worksheet+xml"/>`,
      )
      .join(
        "",
      )}${parts.strings === undefined ? "" : `<Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/>`}${parts.styles === undefined ? "" : `<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>`}</Types>`,
    "_rels/.rels": `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml":
      parts.workbook ??
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${SHEET_NS}" xmlns:r="${DOC_REL}"><sheets>${sheets
        .map(
          (s, i) =>
            `<sheet name="${escape(s.name)}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ""} r:id="rId${i + 1}"/>`,
        )
        .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_REL}">${rels.join("")}</Relationships>`,
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = s.xml;
  });
  if (parts.strings !== undefined) {
    files["xl/sharedStrings.xml"] = parts.strings;
  }
  if (parts.styles !== undefined) files["xl/styles.xml"] = parts.styles;
  return zipOf(files);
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

/** A compound file of `count` 512-byte sectors with the given FAT entries; the FAT itself lives in the first sectors. */
export function compoundFile(opts: {
  count: number;
  fat: Record<number, number>;
  dirStart: number;
  entries: {
    name: string;
    type: number;
    start: number;
    size: number;
    /** The name's length in bytes as written (by default the name's UTF-16 and its terminating NUL). */
    nameLength?: number;
    /** Left, right and child links; by default the root's child is entry 1 and every other link is none. */
    links?: [number, number, number];
  }[];
  difat?: { start: number; count: number; self: boolean };
  /** The MiniFAT's first sector and its number of sectors (by default there is none). */
  miniFat?: { start: number; count: number };
  /** Bytes written at the start of a sector: a MiniFAT, a mini stream, a stream's contents. */
  data?: Record<number, Uint8Array>;
}): Uint8Array {
  const ssz = 512;
  const fatSectors = Math.ceil(opts.count / 128);
  const bytes = new Uint8Array(ssz * (opts.count + 1));
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  setU16(bytes, 0x18, 0x3e);
  setU16(bytes, 0x1a, 3);
  setU16(bytes, 0x1c, 0xfffe);
  setU16(bytes, 0x1e, 9);
  setU16(bytes, 0x20, 6);
  setU32(bytes, 0x2c, fatSectors);
  setU32(bytes, 0x30, opts.dirStart);
  setU32(bytes, 0x38, 4096);
  setU32(bytes, 0x3c, opts.miniFat ? opts.miniFat.start : 0xfffffffe);
  setU32(bytes, 0x40, opts.miniFat ? opts.miniFat.count : 0);
  setU32(bytes, 0x44, opts.difat ? opts.difat.start : 0xfffffffe);
  setU32(bytes, 0x48, opts.difat ? opts.difat.count : 0);
  for (let i = 0; i < 109; i++) {
    setU32(bytes, 0x4c + i * 4, i < fatSectors ? i : 0xffffffff);
  }
  const sector = (i: number) => ssz * (i + 1);
  for (let i = 0; i < opts.count; i++) {
    const value = i < fatSectors ? 0xfffffffd : (opts.fat[i] ?? 0xffffffff);
    setU32(bytes, sector(Math.floor(i / 128)) + (i % 128) * 4, value >>> 0);
  }
  if (opts.difat) {
    const at = sector(opts.difat.start);
    for (let k = 0; k < 127; k++) setU32(bytes, at + k * 4, 0xffffffff);
    setU32(bytes, at + 508, opts.difat.self ? opts.difat.start : 0xfffffffe);
  }
  for (const [at, data] of Object.entries(opts.data ?? {})) {
    bytes.set(data, sector(Number(at)));
  }
  opts.entries.forEach((e, i) => {
    const at = sector(opts.dirStart) + i * 128;
    for (let c = 0; c < e.name.length; c++)
      setU16(bytes, at + c * 2, e.name.charCodeAt(c));
    setU16(bytes, at + 64, e.nameLength ?? (e.name.length + 1) * 2);
    bytes[at + 66] = e.type;
    const [left, right, child] = e.links ?? [
      -1,
      -1,
      i === 0 && opts.entries.length > 1 ? 1 : -1,
    ];
    setU32(bytes, at + 68, left >>> 0);
    setU32(bytes, at + 72, right >>> 0);
    setU32(bytes, at + 76, child >>> 0);
    setU32(bytes, at + 116, e.start >>> 0);
    setU32(bytes, at + 120, e.size);
  });
  return bytes;
}

/**
 * A compound file of a root and `streams` streams in one chain of siblings, each `size` bytes long and all reading the
 * same bytes: the first `size` of a 4 KB mini stream when `size` is below 4096, else one chain of sectors. With many
 * streams that is the fourth review's file that made SheetJS copy the same 4 KB 40'000 times; `nameLength` (the
 * name field holds 64 bytes) the one that made it read 32'767 characters for every name.
 */
export function compoundFileOfStreams(opts: {
  streams: number;
  size: number;
  nameLength?: number;
}): Uint8Array {
  const END = 0xfffffffe;
  const mini = opts.size > 0 && opts.size < 4096;
  const miniSectors = mini ? 8 : 0;
  const chainSectors = opts.size >= 4096 ? Math.ceil(opts.size / 512) : 0;
  const dirSectors = Math.ceil((opts.streams + 1) / 4);
  const rest = (mini ? 1 : 0) + miniSectors + chainSectors + dirSectors;
  let fatSectors = 1;
  while (Math.ceil((fatSectors + rest) / 128) > fatSectors) fatSectors++;
  // The FAT, then the MiniFAT and the mini stream, then the shared chain, then the directory.
  const miniFat = fatSectors;
  const miniStream = miniFat + (mini ? 1 : 0);
  const chain = miniStream + miniSectors;
  const dirStart = chain + chainSectors;
  const fat: Record<number, number> = {};
  const link = (from: number, length: number) => {
    for (let i = 0; i < length; i++) {
      fat[from + i] = i + 1 < length ? from + i + 1 : END;
    }
  };
  const data: Record<number, Uint8Array> = {};
  if (mini) {
    link(miniFat, 1);
    link(miniStream, miniSectors);
    const table = new Uint8Array(512).fill(0xff);
    for (let i = 0; i < 64; i++) {
      setU32(table, i * 4, i < 63 ? i + 1 : END);
    }
    data[miniFat] = table;
    data[miniStream] = new Uint8Array(4096).fill(0x41);
  }
  link(chain, chainSectors);
  if (chainSectors > 0) {
    data[chain] = new Uint8Array(chainSectors * 512).fill(0x42);
  }
  link(dirStart, dirSectors);
  return compoundFile({
    count: fatSectors + rest,
    fat,
    dirStart,
    ...(mini ? { miniFat: { start: miniFat, count: 1 } } : {}),
    data,
    entries: [
      {
        name: "Root Entry",
        type: 5,
        start: mini ? miniStream : END,
        size: mini ? 4096 : 0,
      },
      ...Array.from({ length: opts.streams }, (_, k) => ({
        name: `S${k + 1}`,
        type: 2,
        start: mini ? 0 : opts.size >= 4096 ? chain : END,
        size: opts.size,
        ...(opts.nameLength === undefined
          ? {}
          : { nameLength: opts.nameLength }),
        links: [-1, k + 1 < opts.streams ? k + 2 : -1, -1] as [
          number,
          number,
          number,
        ],
      })),
    ],
  });
}
