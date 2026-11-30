import { inflateSync, zipSync } from "fflate";
import { CostImportError } from "./errors";
import { IMPORT_LIMITS } from "./limits";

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

/** Parts an xlsx carries that are never needed for cell values: they are neither unpacked nor handed on. */
const DROPPED_PREFIXES = [
  "xl/media/",
  "xl/embeddings/",
  "xl/drawings/",
  "xl/charts/",
  "xl/chartsheets/",
  "xl/activeX/",
  "xl/ctrlProps/",
  "xl/printerSettings/",
  "xl/pivotCache/",
  "xl/pivotTables/",
  "xl/externalLinks/",
  "xl/diagrams/",
  "xl/model/",
  "xl/slicers/",
  "xl/slicerCaches/",
  "xl/timelines/",
  "xl/timelineCaches/",
  "xl/queryTables/",
  "xl/richData/",
  "xl/threadedComments/",
  "xl/persons/",
  "customXml/",
  "docProps/",
];

/** Whether a part of the archive is handed to the reader: XML and relationships only, outside the dropped folders. */
export function keepsPart(name: string): boolean {
  if (!/\.(xml|rels)$/i.test(name)) return false;
  return !DROPPED_PREFIXES.some((p) =>
    name.toLowerCase().startsWith(p.toLowerCase()),
  );
}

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

/**
 * Checks an xlsx archive and repacks the parts the reader needs, stored without compression, so that SheetJS (which
 * allocates whatever a local header declares and has no limits of its own) never unpacks anything from the upload:
 * at most `zipEntries` entries, methods 0 and 8 only, no encrypted entries, each part read at most `zipEntryBytes` and all
 * of them `zipTotalBytes` as declared, every part's size and CRC as declared. Media, embedded objects, macros and drawings
 * are dropped unread. Needs `xl/workbook.xml`; an archive without it (xlsb, ods, any other zip) is not a supported type.
 */
export function prepareZip(bytes: Uint8Array): Uint8Array {
  const entries = centralDirectory(bytes);
  const names = new Set<string>();
  const kept: CentralEntry[] = [];
  let total = 0;
  for (const entry of entries) {
    if (names.has(entry.name)) throw unreadable("duplicate entry");
    names.add(entry.name);
    if (entry.flags & 0x1) throw new CostImportError("encrypted");
    if (!keepsPart(entry.name)) continue;
    if (entry.method !== 0 && entry.method !== 8) {
      throw unreadable("unsupported compression");
    }
    if (entry.size > IMPORT_LIMITS.zipEntryBytes) {
      throw new CostImportError("too_large", { limit: "unzipped" });
    }
    total += entry.size;
    if (total > IMPORT_LIMITS.zipTotalBytes) {
      throw new CostImportError("too_large", { limit: "unzipped" });
    }
    kept.push(entry);
  }
  if (!names.has("xl/workbook.xml")) {
    throw new CostImportError("unsupported_type");
  }
  const files: Record<string, Uint8Array> = Object.create(null) as Record<
    string,
    Uint8Array
  >;
  for (const entry of kept)
    files[entry.name] = unpack(dataOf(bytes, entry), entry);
  return zipSync(files, { level: 0 });
}
