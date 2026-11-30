import * as XLSX from "xlsx";
import { checkCfb } from "./cfb";
import { CostImportError } from "./errors";

/*
 * A legacy workbook is read the way an xlsx is: SheetJS's workbook reader never sees the upload's container. Once
 * `checkCfb` has walked its sectors and directory, `XLSX.CFB.read` opens it in time linear in the file (its memory is
 * bounded by the parser's limits: it holds every chain as an array of numbers); SheetJS's own `CFB.find` picks the
 * stream its xls reader would read (`/Workbook`, else `/Book`); that stream alone goes into a new compound file. So no
 * other stream, no property set (`SummaryInformation`, whose property count SheetJS trusts), no `CompObj` and no name that
 * leads SheetJS to another reader (Quattro Pro, Works) reaches it, and which stream is read is decided by SheetJS's own
 * lookup, not by a second reading of the names.
 */

/** What `XLSX.CFB.find` answers (SheetJS types its CFB module as `any`). */
interface CfbEntry {
  type: number;
  content?: ArrayLike<number>;
}

const cfb = XLSX.CFB as {
  read(bytes: Uint8Array, options: { type: "array" }): unknown;
  find(container: unknown, path: string): CfbEntry | null;
  write(container: unknown, options: { type: "array" }): ArrayBuffer;
  utils: {
    cfb_new(): unknown;
    cfb_add(container: unknown, path: string, content: Uint8Array): unknown;
  };
};

const unreadable = (reason: string) =>
  new CostImportError("unreadable", {}, `The workbook is damaged: ${reason}`);

export function rebuildXls(bytes: Uint8Array): Uint8Array {
  checkCfb(bytes);
  let container: unknown;
  try {
    container = cfb.read(bytes, { type: "array" });
  } catch (err) {
    if (!(err instanceof Error) && typeof err !== "string") throw err;
    throw unreadable("the compound file");
  }
  const find = (path: string) => cfb.find(container, path);
  // A password protected xlsx, and what SheetJS's xls reader takes for one.
  if (
    find("EncryptedPackage") ||
    find("EncryptionInfo") ||
    find("/encryption")
  ) {
    throw new CostImportError("encrypted");
  }
  const path = find("/Workbook") ? "/Workbook" : find("/Book") ? "/Book" : null;
  if (path === null) throw new CostImportError("unsupported_type");
  const entry = find(path)!;
  const content = entry.content;
  if (entry.type !== 2 || !content || content.length === 0) {
    throw unreadable("the workbook stream is not a stream with content");
  }
  const rebuilt = cfb.utils.cfb_new();
  cfb.utils.cfb_add(rebuilt, path, Uint8Array.from(content));
  return new Uint8Array(cfb.write(rebuilt, { type: "array" }));
}
