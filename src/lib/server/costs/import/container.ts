import { inflateSync, zipSync } from "fflate";
import { CostImportError } from "./errors";
import { IMPORT_LIMITS } from "./limits";
import {
  MAIN,
  WrittenBudget,
  XML_HEAD,
  readRelationships,
  readWorkbookXml,
  rewriteSheet,
  rewriteStrings,
  rewriteStyles,
} from "./ooxml";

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
const TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/** A relationship target as a part name: relative to `xl/` unless absolute; null for anything leaving the package. */
function partOf(target: string): string | null {
  const path = target.trim();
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

/** A sheet name the way SheetJS would read it (`_x0041_` is `A`), for telling names apart. */
const nameKey = (name: string) =>
  name
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    )
    .toLowerCase();

export interface PreparedWorkbook {
  /** The rebuilt package for SheetJS; its sheets are named `s1`, `s2`, ... */
  bytes: Uint8Array;
  /** The worksheets in order, with their names as the workbook gives them and the rows hidden in them (1-based). */
  sheets: { name: string; hidden: boolean; hiddenRows: number[] }[];
}

/**
 * Checks an xlsx archive and builds a new, minimal one for SheetJS in which every part is written by us, so that nothing
 * of the upload's markup reaches SheetJS (`ooxml.ts`):
 * - the central directory is checked before a byte is unpacked: at most `zipEntries` entries, no ZIP64, no encrypted
 *   entries, no backslashes in names, no two names that differ only in case (SheetJS looks parts up without regard to
 *   case or slash direction); only methods 0 and 8 for the parts that are read;
 * - only `xl/workbook.xml`, its relationships, the worksheets they name under `xl/worksheets/`, the shared strings and
 *   the styles are unpacked, each into a buffer of exactly its declared size, checked against size and CRC, within
 *   `partBytes` / `unzippedBytes`, and read with a strict reader (well-formed, no DOCTYPE);
 * - the content types, the package relationships, the workbook (sheets named `s1`, `s2`, ..., hidden state, the 1904
 *   flag), its relationships, every worksheet (its cells only), the shared strings (as plain texts) and the styles (number
 *   and cell formats) are written anew; at most `sheets` worksheets with distinct names, `cells` cells, `strings` shared
 *   strings.
 * The result is stored without compression, so SheetJS never inflates anything from the upload. An archive without
 * `xl/workbook.xml` (xlsb, ods, Numbers, any other zip) is not a supported type.
 */
export function prepareZip(bytes: Uint8Array): PreparedWorkbook {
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
  const workbook = readWorkbookXml(
    read("xl/workbook.xml", IMPORT_LIMITS.smallPartBytes) ?? "",
  );
  const rels = readRelationships(
    read("xl/_rels/workbook.xml.rels", IMPORT_LIMITS.smallPartBytes) ?? "",
  );
  const sheets: { name: string; hidden: boolean; part: string }[] = [];
  const parts = new Set<string>();
  const names = new Set<string>();
  for (const sheet of workbook.sheets) {
    const target = rels.get(sheet.rid);
    if (!target || target.external || !target.type.endsWith("/worksheet")) {
      continue;
    }
    const part = partOf(target.target);
    if (part === null) continue;
    if (!part.startsWith("xl/worksheets/") || !part.endsWith(".xml")) {
      throw unreadable("a sheet lives outside xl/worksheets");
    }
    if (parts.has(part)) throw unreadable("two sheets share a part");
    parts.add(part);
    if (sheet.name.trim() === "") throw unreadable("a sheet without a name");
    const key = nameKey(sheet.name);
    if (names.has(key)) throw unreadable("two sheets with the same name");
    names.add(key);
    sheets.push({
      name: sheet.name,
      hidden: sheet.state === "hidden" || sheet.state === "veryHidden",
      part,
    });
    if (sheets.length > IMPORT_LIMITS.sheets) {
      throw new CostImportError("too_large", { limit: "sheets" });
    }
  }
  if (sheets.length === 0) throw unreadable("no worksheet");
  const byType = (suffix: string) => {
    for (const rel of rels.values()) {
      if (!rel.external && rel.type.endsWith(suffix)) return partOf(rel.target);
    }
    return null;
  };

  const enc = new TextEncoder();
  const budget = new WrittenBudget();
  const files: Record<string, Uint8Array> = Object.create(null) as Record<
    string,
    Uint8Array
  >;
  const overrides: string[] = [
    `<Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>`,
  ];
  const workbookRels: string[] = [];

  const stylesPart = byType("/styles");
  const stylesXml =
    stylesPart === null ? null : read(stylesPart, IMPORT_LIMITS.smallPartBytes);
  let xfs = 0;
  if (stylesXml !== null) {
    const styles = rewriteStyles(stylesXml, budget);
    xfs = styles.xfs;
    files["xl/styles.xml"] = enc.encode(styles.xml);
    overrides.push(
      `<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>`,
    );
    workbookRels.push(
      `<Relationship Id="rIdStyles" Type="${DOC_REL}/styles" Target="styles.xml"/>`,
    );
  }
  const stringsPart = byType("/sharedStrings");
  const stringsXml =
    stringsPart === null ? null : read(stringsPart, IMPORT_LIMITS.partBytes);
  let strings: string[] | null = null;
  if (stringsXml !== null) {
    const rewritten = rewriteStrings(stringsXml, budget);
    strings = rewritten.texts;
    files["xl/sharedStrings.xml"] = enc.encode(rewritten.xml);
    overrides.push(
      `<Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/>`,
    );
    workbookRels.push(
      `<Relationship Id="rIdStrings" Type="${DOC_REL}/sharedStrings" Target="sharedStrings.xml"/>`,
    );
  }

  const sheetTags: string[] = [];
  const hiddenRows: number[][] = [];
  let cells = 0;
  sheets.forEach((sheet, i) => {
    const xml = read(sheet.part, IMPORT_LIMITS.partBytes);
    if (xml === null) throw unreadable("a sheet's part is missing");
    const rewritten = rewriteSheet(xml, {
      strings,
      xfs,
      cellsLeft: IMPORT_LIMITS.cells - cells,
      budget,
    });
    cells += rewritten.cells;
    hiddenRows.push(rewritten.hiddenRows);
    const n = i + 1;
    files[`xl/worksheets/sheet${n}.xml`] = enc.encode(rewritten.xml);
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${TYPE}.worksheet+xml"/>`,
    );
    workbookRels.push(
      `<Relationship Id="rId${n}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`,
    );
    sheetTags.push(`<sheet name="s${n}" sheetId="${n}" r:id="rId${n}"/>`);
  });
  files["[Content_Types].xml"] = enc.encode(
    `${XML_HEAD}<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`,
  );
  files["_rels/.rels"] = enc.encode(
    `${XML_HEAD}<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  files["xl/workbook.xml"] = enc.encode(
    `${XML_HEAD}<workbook xmlns="${MAIN}" xmlns:r="${DOC_REL}">${workbook.date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheetTags.join("")}</sheets></workbook>`,
  );
  files["xl/_rels/workbook.xml.rels"] = enc.encode(
    `${XML_HEAD}<Relationships xmlns="${REL}">${workbookRels.join("")}</Relationships>`,
  );
  return {
    bytes: zipSync(files, { level: 0 }),
    sheets: sheets.map(({ name, hidden }, i) => ({
      name,
      hidden,
      hiddenRows: hiddenRows[i]!,
    })),
  };
}
