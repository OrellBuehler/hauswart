import { checkCfb } from "./cfb";
import { prepareZip, sniff } from "./container";
import { decodeText, parseCsv } from "./csv-text";
import { CostImportError } from "./errors";
import type { ParsedFile, ParseJob } from "./grid";
import { readWorkbook } from "./workbook";

/** The one sheet of a CSV file. */
export const CSV_SHEET = "csv";

/**
 * Reads an uploaded file: an xlsx archive is checked and repacked first, a legacy workbook's compound file checked, and
 * anything else read as CSV text by our own reader. Throws `CostImportError` for every refusal. Runs in the parser process
 * (`runner.ts`); tests call it directly.
 */
export function parseFile(job: ParseJob): ParsedFile {
  const kind = sniff(job.bytes);
  if (kind === "zip") {
    return readWorkbook(prepareZip(job.bytes), "xlsx", job.sheet);
  }
  if (kind === "cfb") {
    const { streams } = checkCfb(job.bytes);
    if (streams.has("EncryptedPackage") || streams.has("EncryptionInfo")) {
      throw new CostImportError("encrypted");
    }
    if (!streams.has("Workbook") && !streams.has("Book")) {
      throw new CostImportError("unsupported_type");
    }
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
