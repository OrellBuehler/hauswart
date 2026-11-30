import { checkCfb } from "./cfb";
import { prepareZip, sniff } from "./container";
import { CSV_SHEET, decodeText, parseCsv } from "./csv-text";
import { CostImportError } from "./errors";
import type { ParsedFile, ParseJob } from "./grid";
import { readWorkbook } from "./workbook";

export { CSV_SHEET };

/**
 * Reads an uploaded file: an xlsx archive is checked and repacked first, a legacy workbook's compound file checked, and
 * anything else read as CSV text by our own reader. Throws `CostImportError` for every refusal. Runs in the parser process
 * (`runner.ts`); tests call it directly.
 */
export function parseFile(job: ParseJob): ParsedFile {
  const kind = sniff(job.bytes);
  if (kind === "zip") {
    const prepared = prepareZip(job.bytes);
    // What the rebuild read and wrote is garbage now: collect it before SheetJS starts, which keeps the parser's peak about
    // 60 MiB lower for the largest workbook the caps allow.
    Bun.gc(true);
    return readWorkbook(prepared.bytes, "xlsx", job.sheet, prepared.sheets);
  }
  if (kind === "cfb") {
    const { streams, workbook } = checkCfb(job.bytes);
    if (streams.has("EncryptedPackage") || streams.has("EncryptionInfo")) {
      throw new CostImportError("encrypted");
    }
    if (!workbook) throw new CostImportError("unsupported_type");
    return readWorkbook(job.bytes, "xls", job.sheet);
  }
  const { rows, delimiter } = parseCsv(decodeText(job.bytes));
  if (job.sheet !== undefined && job.sheet !== CSV_SHEET) {
    throw new CostImportError("unknown_sheet", { sheets: [CSV_SHEET] });
  }
  return {
    format: "csv",
    sheets: [{ name: CSV_SHEET, hidden: false, rows: rows.length }],
    sheet: CSV_SHEET,
    rows,
    date1904: false,
    delimiter,
  };
}
