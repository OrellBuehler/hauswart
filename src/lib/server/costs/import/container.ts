import { inflateSync, zipSync } from "fflate";
import { CostImportError } from "./errors";
import { IMPORT_LIMITS } from "./limits";
import {
  attribute,
  attributesOf,
  countElements,
  escapeXml,
  findElement,
  openTags,
  rootElement,
  unescapeXml,
} from "./xml";

export type Container = "zip" | "cfb" | "text";

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
  magic.every((b, i) => bytes[i] === b);

/**
 * What a file is, by its first bytes alone (never by its name): an xlsx archive (zip), a legacy workbook (a compound
 * file, CFB) or text, which is read as CSV. An empty or oversized file is refused; anything else that is binary is
 * judged by the text reader.
 */
export function sniff(bytes: Uint8Array): Container {
  if (bytes.length === 0) throw new CostImportError("empty");
  if (bytes.length > IMPORT_LIMITS.fileBytes) {
    throw new CostImportError("too_large", { limit: "file" });
  }
  if (startsWith(bytes, ZIP_MAGIC)) return "zip";
  if (startsWith(bytes, CFB_MAGIC)) return "cfb";
  return "text";
}

const u16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number) =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

interface CentralEntry {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const unreadable = (reason: string) =>
  new CostImportError("unreadable", {}, `The archive is damaged: ${reason}`);

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const last = bytes.length - 22;
  const first = Math.max(0, last - 0xffff);
  for (let at = last; at >= first; at--) {
    if (u32(bytes, at) === EOCD) return at;
  }
  throw unreadable("no central directory");
}

/**
 * The central directory, read by hand so that every declared size, flag and method is checked before a single byte is
 * unpacked. ZIP64 archives are refused: an xlsx of at most 5 MiB never needs one.
 */
function centralDirectory(bytes: Uint8Array): CentralEntry[] {
  const end = findEndOfCentralDirectory(bytes);
  if (u16(bytes, end + 4) !== 0 || u16(bytes, end + 6) !== 0) {
    throw unreadable("archive spans several disks");
  }
  const count = u16(bytes, end + 10);
  const size = u32(bytes, end + 12);
  const offset = u32(bytes, end + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw unreadable("ZIP64 archives are not read");
  }
  if (count > IMPORT_LIMITS.zipEntries) {
    throw new CostImportError("too_large", { limit: "entries" });
  }
  if (offset + size > end) throw unreadable("central directory out of range");
  const entries: CentralEntry[] = [];
  const decoder = new TextDecoder();
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(bytes, at) !== CENTRAL) {
      throw unreadable("central directory entry");
    }
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    if (at + 46 + nameLength > end) throw unreadable("entry name");
    entries.push({
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
      flags: u16(bytes, at + 8),
      method: u16(bytes, at + 10),
      crc: u32(bytes, at + 16),
      compressedSize: u32(bytes, at + 20),
      size: u32(bytes, at + 24),
      localOffset: u32(bytes, at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function dataOf(bytes: Uint8Array, entry: CentralEntry): Uint8Array {
  const at = entry.localOffset;
  if (at + 30 > bytes.length || u32(bytes, at) !== LOCAL) {
    throw unreadable("local header");
  }
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw unreadable("entry data out of range");
  return bytes.subarray(start, end);
}

function unpack(data: Uint8Array, entry: CentralEntry): Uint8Array {
  let out: Uint8Array;
  if (entry.method === 0) {
    out = data;
  } else {
    try {
      // A buffer of the declared size and no more: fflate never grows a buffer it was given.
      out = inflateSync(data, { out: new Uint8Array(entry.size) });
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      throw unreadable("compressed data");
    }
  }
  if (out.length !== entry.size || Bun.hash.crc32(out) >>> 0 !== entry.crc) {
    throw unreadable("entry does not match its declared size or checksum");
  }
  return out;
}

const CT = "http://schemas.openxmlformats.org/package/2006/content-types";
const REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** A relationship target as a part name: relative to `xl/` unless absolute; null for anything leaving the package. */
function partOf(target: string): string | null {
  const path = unescapeXml(target).trim();
  if (path === "" || path.includes("\\") || /^[a-z]+:/i.test(path)) return null;
  const full = path.startsWith("/") ? path.slice(1) : `xl/${path}`;
  const segments: string[] = [];
  for (const segment of full.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  return segments.join("/").toLowerCase();
}

/** The open tag of the document element and its name; the part is unreadable without one. */
function rootOf(xml: string, local: string): { openTag: string; name: string } {
  const root = rootElement(xml);
  const name = root?.name ?? "";
  if (
    !root ||
    root.selfClosing ||
    name.slice(name.indexOf(":") + 1) !== local
  ) {
    throw unreadable(`no ${local} element`);
  }
  return { openTag: root.openTag, name };
}

/** A worksheet reduced to its cells: the document element and `sheetData`, nothing else (hyperlinks, merges, ...). */
function cellsOnly(xml: string): { xml: string; cells: number } {
  const root = rootOf(xml, "worksheet");
  const data = findElement(xml, "sheetData");
  const prefix = root.name.includes(":")
    ? root.name.slice(0, root.name.indexOf(":") + 1)
    : "";
  const body = data ? xml.slice(data.start, data.end) : `<${prefix}sheetData/>`;
  const cells = data ? countElements(xml, "c", data.start, data.end) : 0;
  return { xml: `${XML_HEAD}${root.openTag}${body}</${root.name}>`, cells };
}

/** The styles reduced to what tells dates and percentages apart: the number formats and the cell formats. */
function formatsOnly(xml: string): string {
  const root = rootOf(xml, "styleSheet");
  const numFmts = findElement(xml, "numFmts");
  const cellXfs = findElement(xml, "cellXfs");
  const formats = numFmts
    ? countElements(xml, "numFmt", numFmts.start, numFmts.end)
    : 0;
  const xfs = cellXfs
    ? countElements(xml, "xf", cellXfs.start, cellXfs.end)
    : 0;
  if (
    formats > IMPORT_LIMITS.numberFormats ||
    xfs > IMPORT_LIMITS.cellFormats
  ) {
    throw new CostImportError("too_large", { limit: "styles" });
  }
  const part = (e: typeof numFmts) => (e ? xml.slice(e.start, e.end) : "");
  return `${XML_HEAD}${root.openTag}${part(numFmts)}${part(cellXfs)}</${root.name}>`;
}

interface SheetRef {
  name: string;
  hidden: string | undefined;
  part: string;
}

/**
 * The sheets of a workbook that are worksheets, with the part each lives in: from `xl/workbook.xml` and its
 * relationships, by our own reading. Chart and dialog sheets are left out; two sheets in one part are refused.
 */
function sheetsOf(
  workbook: string,
  rels: string,
): {
  sheets: SheetRef[];
  date1904: boolean;
  strings: string | null;
  styles: string | null;
} {
  rootOf(workbook, "workbook");
  const targets = new Map<string, { type: string; part: string | null }>();
  for (const tag of openTags(rels, "Relationship")) {
    const a = attributesOf(tag);
    const id = a.get("Id");
    if (id === undefined || a.get("TargetMode") === "External") continue;
    targets.set(unescapeXml(id), {
      type: a.get("Type") ?? "",
      part: partOf(a.get("Target") ?? ""),
    });
  }
  const pr = findElement(workbook, "workbookPr");
  const flag = pr ? attribute(attributesOf(pr.openTag), "date1904") : undefined;
  const sheets: SheetRef[] = [];
  const parts = new Set<string>();
  const list = findElement(workbook, "sheets");
  for (const tag of list
    ? openTags(workbook, "sheet", list.start, list.end)
    : []) {
    const a = attributesOf(tag);
    const id = attribute(a, "id");
    const target = id === undefined ? undefined : targets.get(unescapeXml(id));
    if (
      !target ||
      !target.type.endsWith("/worksheet") ||
      target.part === null
    ) {
      continue;
    }
    if (
      !target.part.startsWith("xl/worksheets/") ||
      !target.part.endsWith(".xml")
    ) {
      throw unreadable("a sheet lives outside xl/worksheets");
    }
    if (parts.has(target.part)) throw unreadable("two sheets share a part");
    parts.add(target.part);
    sheets.push({
      name: unescapeXml(a.get("name") ?? ""),
      hidden: a.get("state"),
      part: target.part,
    });
    if (sheets.length > IMPORT_LIMITS.sheets) {
      throw new CostImportError("too_large", { limit: "sheets" });
    }
  }
  const byType = (suffix: string) =>
    [...targets.values()].find((t) => t.type.endsWith(suffix))?.part ?? null;
  return {
    sheets,
    date1904: flag === "1" || flag === "true",
    strings: byType("/sharedStrings"),
    styles: byType("/styles"),
  };
}

/**
 * Checks an xlsx archive and builds a new, minimal one for SheetJS from what it needs for cell values, so that nothing
 * in the upload decides how SheetJS reads it:
 * - the central directory is checked before a byte is unpacked: at most `zipEntries` entries, no ZIP64, no encrypted
 *   entries, no backslashes in names, no two names that differ only in case (SheetJS looks parts up without regard to
 *   case or slash direction); only methods 0 and 8 for the parts that are read;
 * - only `xl/workbook.xml`, its relationships, the worksheets they name under `xl/worksheets/`, the shared strings and
 *   the styles are unpacked, each into a buffer of exactly its declared size, checked against size and CRC, within
 *   `partBytes` / `unzippedBytes`;
 * - the content types, the package relationships, the workbook (sheet names, hidden state, the 1904 flag) and its
 *   relationships are written anew; every worksheet keeps only its `sheetData` (hyperlinks, merges, validations,
 *   conditional formats and the like are dropped: SheetJS expands some of their ranges cell by cell); the styles keep
 *   only number and cell formats; at most `sheets` sheets, `cells` cells, `strings` shared strings.
 * The result is stored without compression, so SheetJS never inflates anything from the upload. An archive without
 * `xl/workbook.xml` (xlsb, ods, Numbers, any other zip) is not a supported type.
 */
export function prepareZip(bytes: Uint8Array): Uint8Array {
  const entries = centralDirectory(bytes);
  const byName = new Map<string, CentralEntry>();
  for (const entry of entries) {
    if (entry.name.includes("\\")) throw unreadable("backslash in a name");
    const key = entry.name.toLowerCase();
    if (byName.has(key)) throw unreadable("duplicate entry");
    if (entry.flags & 0x1) throw new CostImportError("encrypted");
    byName.set(key, entry);
  }
  if (!byName.has("xl/workbook.xml")) {
    throw new CostImportError("unsupported_type");
  }
  let total = 0;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const read = (name: string, cap: number): string | null => {
    const entry = byName.get(name);
    if (!entry) return null;
    if (entry.method !== 0 && entry.method !== 8) {
      throw unreadable("unsupported compression");
    }
    total += entry.size;
    if (entry.size > cap || total > IMPORT_LIMITS.unzippedBytes) {
      throw new CostImportError("too_large", { limit: "unzipped" });
    }
    return decoder.decode(unpack(dataOf(bytes, entry), entry));
  };
  const workbook = read("xl/workbook.xml", IMPORT_LIMITS.smallPartBytes) ?? "";
  const rels =
    read("xl/_rels/workbook.xml.rels", IMPORT_LIMITS.smallPartBytes) ?? "";
  const { sheets, date1904, strings, styles } = sheetsOf(workbook, rels);
  if (sheets.length === 0) throw unreadable("no worksheet");

  const enc = new TextEncoder();
  const files: Record<string, Uint8Array> = Object.create(null) as Record<
    string,
    Uint8Array
  >;
  const overrides: string[] = [
    `<Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>`,
  ];
  const workbookRels: string[] = [];
  const sheetTags: string[] = [];
  let cells = 0;
  sheets.forEach((sheet, i) => {
    const xml = read(sheet.part, IMPORT_LIMITS.partBytes);
    if (xml === null) throw unreadable("a sheet's part is missing");
    const reduced = cellsOnly(xml);
    cells += reduced.cells;
    if (cells > IMPORT_LIMITS.cells) {
      throw new CostImportError("too_large", { limit: "cells" });
    }
    const n = i + 1;
    files[`xl/worksheets/sheet${n}.xml`] = enc.encode(reduced.xml);
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${TYPE}.worksheet+xml"/>`,
    );
    workbookRels.push(
      `<Relationship Id="rId${n}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`,
    );
    const state =
      sheet.hidden === "hidden" || sheet.hidden === "veryHidden"
        ? ` state="${sheet.hidden}"`
        : "";
    sheetTags.push(
      `<sheet name="${escapeXml(sheet.name)}" sheetId="${n}"${state} r:id="rId${n}"/>`,
    );
  });
  const sst = strings === null ? null : read(strings, IMPORT_LIMITS.partBytes);
  if (sst !== null) {
    rootOf(sst, "sst");
    if (countElements(sst, "si") > IMPORT_LIMITS.strings) {
      throw new CostImportError("too_large", { limit: "strings" });
    }
    files["xl/sharedStrings.xml"] = enc.encode(sst);
    overrides.push(
      `<Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/>`,
    );
    workbookRels.push(
      `<Relationship Id="rIdStrings" Type="${DOC_REL}/sharedStrings" Target="sharedStrings.xml"/>`,
    );
  }
  const sty =
    styles === null ? null : read(styles, IMPORT_LIMITS.smallPartBytes);
  if (sty !== null) {
    files["xl/styles.xml"] = enc.encode(formatsOnly(sty));
    overrides.push(
      `<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>`,
    );
    workbookRels.push(
      `<Relationship Id="rIdStyles" Type="${DOC_REL}/styles" Target="styles.xml"/>`,
    );
  }
  files["[Content_Types].xml"] = enc.encode(
    `${XML_HEAD}<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`,
  );
  files["_rels/.rels"] = enc.encode(
    `${XML_HEAD}<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  files["xl/workbook.xml"] = enc.encode(
    `${XML_HEAD}<workbook xmlns="${MAIN}" xmlns:r="${DOC_REL}">${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheetTags.join("")}</sheets></workbook>`,
  );
  files["xl/_rels/workbook.xml.rels"] = enc.encode(
    `${XML_HEAD}<Relationships xmlns="${REL}">${workbookRels.join("")}</Relationships>`,
  );
  return zipSync(files, { level: 0 });
}
