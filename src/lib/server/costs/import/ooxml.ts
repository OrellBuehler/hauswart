import { CostImportError } from "./errors";
import { IMPORT_LIMITS } from "./limits";
import { CLOSE, END, OPEN, TEXT, XmlReader } from "./xml";

/*
 * The parts of an xlsx that are read, read with our own strict reader (`xml.ts`) and written anew: nothing of the upload's
 * markup reaches SheetJS, only elements and attributes we emit with values we escaped. SheetJS reads XML with regular
 * expressions (a `sheetData` ends at the first `</x:sheetData>` whatever its prefix, a tag pattern cannot cross a `<`, a
 * `<sheetData>` inside a comment counts), so any text copied from the upload could make it see elements we never saw.
 */

export const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const XML_HEAD =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The spreadsheet namespaces read (transitional and strict); elements in any other are not the workbook's. */
const SHEET = [MAIN, "http://purl.oclc.org/ooxml/spreadsheetml/main"];
const PACKAGE_RELATIONSHIPS = [
  "http://schemas.openxmlformats.org/package/2006/relationships",
];
/** `r:id` of a sheet. */
const DOCUMENT_RELATIONSHIPS = [
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "http://purl.oclc.org/ooxml/officeDocument/relationships",
];

/**
 * A text as long as it needs to be for the 4000 characters the importer keeps of a cell: SheetJS shortens text only where
 * it reads `_xHHHH_` (7 characters become 1) and `\r\n` (2 become 1), so 2 x 4000 characters keep them, and 7 x 4000 where
 * the text holds `_x`.
 */
function clip(text: string): string {
  const plain = 2 * IMPORT_LIMITS.cellChars;
  if (text.length <= plain) return text;
  const coded = 7 * IMPORT_LIMITS.cellChars;
  return text.slice(0, text.slice(0, coded).includes("_x") ? coded : plain);
}

/** Text content: `&`, `<`, `>` escaped, quotes as they are (escaping them made a part of quotes six times larger). */
const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** An attribute value: quotes escaped too. */
const escapeAttribute = (text: string) =>
  escapeText(text).replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** What the rebuilt package may hold, in characters of XML written, across all its parts (`unzipped` beyond). */
export class WrittenBudget {
  constructor(private left: number = IMPORT_LIMITS.writtenChars) {}

  spend(text: string): string {
    this.left -= text.length;
    if (this.left < 0) {
      throw new CostImportError("too_large", { limit: "unzipped" });
    }
    return text;
  }
}

/** The most columns the importer reads; a value further right is all it needs to know of a row (`too_many_columns`). */
const COLUMNS = IMPORT_LIMITS.columns;
const MAX_COLUMN = 16_384;
const MAX_ROW = 1_048_576;
/** How deep elements inside a shared or inline string are followed (a run and its properties need two). */
const MAX_TEXT_DEPTH = 16;

const unreadable = (reason: string) =>
  new CostImportError("unreadable", {}, `The file is damaged: ${reason}`);

/** Opens a part: its document element must have this local name, in one of these namespaces. */
function rootOf(
  xml: string,
  local: string,
  namespaces: readonly string[] = SHEET,
): XmlReader {
  const reader = new XmlReader(xml);
  for (;;) {
    const token = reader.next();
    if (token === END) throw unreadable(`no ${local} element`);
    if (token !== OPEN) continue;
    if (reader.local !== local || !namespaces.includes(reader.namespace)) {
      throw unreadable(`no ${local} element`);
    }
    return reader;
  }
}

/**
 * Calls `child` for every element directly inside the one just opened that is in one of these namespaces; every other
 * element (`mc:AlternateContent`, extensions, ...) and every element `child` does not read to its end is skipped.
 */
function eachChild(
  reader: XmlReader,
  child: (local: string) => void,
  namespaces: readonly string[] = SHEET,
): void {
  const depth = reader.depth;
  if (reader.selfClosing) {
    reader.next();
    return;
  }
  for (;;) {
    const token = reader.next();
    if (token === END) throw unreadable("an element is not closed");
    if (token === CLOSE && reader.depth < depth) return;
    if (token === OPEN && reader.depth === depth + 1) {
      if (namespaces.includes(reader.namespace)) child(reader.local);
      if (reader.depth > depth) reader.skipElement();
    }
  }
}

/** The text inside the element just opened: its text and CDATA, child elements left out. */
function textOf(reader: XmlReader): string {
  if (reader.selfClosing) {
    reader.next();
    return "";
  }
  const depth = reader.depth;
  let text = "";
  for (;;) {
    const token = reader.next();
    if (token === END) throw unreadable("an element is not closed");
    if (token === CLOSE && reader.depth < depth) return text;
    if (token === TEXT && reader.depth === depth) text += reader.text();
  }
}

/**
 * The text of a shared string (`si`) or an inline string (`is`), the way SheetJS reads one: a first child `t` is the
 * whole text; otherwise the texts of every `t` outside phonetic runs (`rPh`) together; nothing without either.
 */
function richTextOf(reader: XmlReader): string {
  let first = true;
  let plain: string | null = null;
  let runs = "";
  let hasRun = false;
  const collect = (local: string, phonetic: boolean, depth: number): void => {
    if (local === "t") {
      const text = textOf(reader);
      if (!phonetic) runs += text;
      return;
    }
    if (depth > MAX_TEXT_DEPTH) throw unreadable("a string is nested too deep");
    if (local === "r") hasRun = true;
    const inPhonetic = phonetic || local === "rPh";
    eachChild(reader, (inner) => collect(inner, inPhonetic, depth + 1));
  };
  eachChild(reader, (local) => {
    if (first && local === "t") {
      plain = textOf(reader);
    } else if (plain === null) {
      collect(local, false, 1);
    }
    first = false;
  });
  if (plain !== null) return plain;
  return hasRun ? runs : "";
}

export interface WorkbookInfo {
  sheets: { name: string; state: string | undefined; rid: string }[];
  date1904: boolean;
}

/** The sheets of `xl/workbook.xml` (name, state, relationship id) and the 1904 flag. */
export function readWorkbookXml(xml: string): WorkbookInfo {
  const reader = rootOf(xml, "workbook");
  const sheets: WorkbookInfo["sheets"] = [];
  let date1904 = false;
  eachChild(reader, (local) => {
    if (local === "workbookPr") {
      const flag = reader.attribute("date1904");
      date1904 = flag === "1" || flag === "true";
    } else if (local === "sheets") {
      eachChild(reader, (inner) => {
        if (inner !== "sheet") return;
        sheets.push({
          name: reader.attribute("name") ?? "",
          state: reader.attribute("state"),
          rid: reader.attributeIn("id", DOCUMENT_RELATIONSHIPS) ?? "",
        });
        if (sheets.length > IMPORT_LIMITS.sheets * 4) {
          throw new CostImportError("too_large", { limit: "sheets" });
        }
      });
    }
  });
  return { sheets, date1904 };
}

/** The relationships of a part by id: type, target as written, and whether the target is outside the package. */
export function readRelationships(
  xml: string,
): Map<string, { type: string; target: string; external: boolean }> {
  const out = new Map<
    string,
    { type: string; target: string; external: boolean }
  >();
  if (xml.trim() === "") return out;
  const reader = rootOf(xml, "Relationships", PACKAGE_RELATIONSHIPS);
  eachChild(
    reader,
    (local) => {
      if (local !== "Relationship") return;
      const id = reader.attribute("Id");
      if (id === undefined || out.has(id)) return;
      out.set(id, {
        type: reader.attribute("Type") ?? "",
        target: reader.attribute("Target") ?? "",
        external: reader.attribute("TargetMode") === "External",
      });
      if (out.size > IMPORT_LIMITS.zipEntries * 4) {
        throw unreadable("too many relationships");
      }
    },
    PACKAGE_RELATIONSHIPS,
  );
  return out;
}

/** The styles reduced to what tells dates and percentages apart, written anew: number formats and cell formats. */
export function rewriteStyles(
  xml: string,
  budget: WrittenBudget,
): { xml: string; xfs: number } {
  const reader = rootOf(xml, "styleSheet");
  const formats: string[] = [];
  const xfs: string[] = [];
  let seenFormats = false;
  let seenXfs = false;
  eachChild(reader, (local) => {
    if (local === "numFmts" && !seenFormats) {
      seenFormats = true;
      eachChild(reader, (inner) => {
        if (inner !== "numFmt") return;
        const id = reader.attribute("numFmtId") ?? "";
        const code = reader.attribute("formatCode") ?? "";
        if (
          formats.length >= IMPORT_LIMITS.numberFormats ||
          code.length > 1000
        ) {
          throw new CostImportError("too_large", { limit: "styles" });
        }
        if (!/^\d{1,5}$/.test(id)) return;
        formats.push(
          budget.spend(
            `<numFmt numFmtId="${Number(id)}" formatCode="${escapeAttribute(code)}"/>`,
          ),
        );
      });
    } else if (local === "cellXfs" && !seenXfs) {
      seenXfs = true;
      eachChild(reader, (inner) => {
        if (inner !== "xf") return;
        if (xfs.length >= IMPORT_LIMITS.cellFormats) {
          throw new CostImportError("too_large", { limit: "styles" });
        }
        const id = reader.attribute("numFmtId") ?? "";
        xfs.push(
          budget.spend(
            /^\d{1,5}$/.test(id) ? `<xf numFmtId="${Number(id)}"/>` : "<xf/>",
          ),
        );
      });
    }
  });
  return {
    xml: `${XML_HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="${formats.length}">${formats.join("")}</numFmts><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs></styleSheet>`,
    xfs: xfs.length,
  };
}

/** The shared strings, written anew as plain texts (rich text runs joined, phonetic runs left out). */
export function rewriteStrings(
  xml: string,
  budget: WrittenBudget,
): { xml: string; texts: string[] } {
  const reader = rootOf(xml, "sst");
  const texts: string[] = [];
  eachChild(reader, (local) => {
    if (local !== "si") return;
    if (texts.length >= IMPORT_LIMITS.strings) {
      throw new CostImportError("too_large", { limit: "strings" });
    }
    texts.push(clip(richTextOf(reader)));
  });
  const body = texts
    .map((t) => budget.spend(`<si><t>${escapeText(t)}</t></si>`))
    .join("");
  return {
    xml: `${XML_HEAD}<sst xmlns="${MAIN}" count="${texts.length}" uniqueCount="${texts.length}">${body}</sst>`,
    texts,
  };
}

function columnLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** A cell reference (`B7`): the column (0-based) and the row (1-based); null when it is not one. */
function parseRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = Number(m[2]);
  if (col > MAX_COLUMN || row > MAX_ROW) return null;
  return { col: col - 1, row };
}

const ISO_DATE = /^(\d{4}-\d{2}-\d{2})/;
/** A number as XML Schema writes a double, without INF and NaN: what a numeric cell's value must be. */
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A numeric cell's value in a form SheetJS reads exactly as written; null for anything that is no number. */
function canonicalNumber(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length > 64 || !DECIMAL.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? String(value) : null;
}

interface CellPieces {
  t: string | undefined;
  s: string;
  v: string | undefined;
  inline: string | undefined;
}

/**
 * The `<c>` written for SheetJS, or null for a cell SheetJS would skip, and whether it holds a value. Types the importer
 * reads: shared and inline strings, formula strings, booleans, errors, numbers. Numbers are written in their canonical form
 * (`12abc`, which SheetJS's `parseFloat` read as 12, is an error); a shared string's index must be a plain number naming
 * a string; an ISO date cell (`t="d"`) becomes the calendar date as written (an offset such as `+02:00` never moves it to
 * another day); text is cut to what the importer can keep of it (`clip`).
 */
function cellXml(
  ref: string,
  cell: CellPieces,
  strings: readonly string[] | null,
): { xml: string; valued: boolean } | null {
  const s = cell.s;
  const inline = (text: string) => ({
    xml: `<c r="${ref}"${s} t="inlineStr"><is><t>${escapeText(clip(text))}</t></is></c>`,
    valued: text.trim() !== "",
  });
  const error = (code: string) => ({
    xml: `<c r="${ref}"${s} t="e"><v>${code}</v></c>`,
    valued: true,
  });
  switch (cell.t) {
    case "inlineStr":
      return inline(cell.inline ?? "");
    case "s": {
      if (cell.v === undefined || cell.v === "") return null;
      const index = /^\d{1,9}$/.test(cell.v.trim())
        ? Number(cell.v.trim())
        : -1;
      const text = strings && index >= 0 ? strings[index] : undefined;
      if (text === undefined) return error("#REF!");
      return {
        xml: `<c r="${ref}"${s} t="s"><v>${index}</v></c>`,
        valued: text.trim() !== "",
      };
    }
    case "str": {
      const text = clip(cell.v ?? "");
      return {
        xml: `<c r="${ref}"${s} t="str"><v>${escapeText(text)}</v></c>`,
        valued: text.trim() !== "",
      };
    }
    case "b":
      return {
        xml: `<c r="${ref}"${s} t="b"><v>${cell.v === "1" || cell.v === "true" ? 1 : 0}</v></c>`,
        valued: true,
      };
    case "e":
      return {
        xml: `<c r="${ref}"${s} t="e"><v>${escapeText((cell.v ?? "").slice(0, 64))}</v></c>`,
        valued: true,
      };
    case "d": {
      const date = ISO_DATE.exec((cell.v ?? "").trim().slice(0, 64));
      return date ? inline(date[1]!) : error("#VALUE!");
    }
    case undefined:
    case "n": {
      if (cell.v === undefined || cell.v === "") return null;
      const number = canonicalNumber(cell.v);
      if (number === null) return error("#VALUE!");
      return { xml: `<c r="${ref}"${s}><v>${number}</v></c>`, valued: true };
    }
    default:
      return null;
  }
}

/**
 * A worksheet written anew from its cells: a fixed document element, one `sheetData`, and for every cell only its
 * position (`r`, computed here), its style (`s`, when it names a cell format) and its value. Cells right of the first
 * `COLUMNS` columns are reduced to the first one per row that holds a value, placed in the first column beyond them, so
 * the importer still refuses the row (`too_many_columns`) while SheetJS never builds a row thousands of cells wide.
 * Everything outside `sheetData` (hyperlinks, merges, validations, ...) is never read. Refused: a second `sheetData`, a
 * row number past 1,048,576 (also one reached by counting rows without a number), a cell reference that is malformed or
 * past column XFD, and rows or cells out of order: row numbers must rise, and so must cell positions (row, then column)
 * through the sheet, as Excel and LibreOffice write them. That also refuses two cells with the same reference (Excel
 * shows one of them; which one a reader keeps is not something to guess) without remembering a single position, so
 * millions of empty cells cost no memory. Rows hidden in the workbook (by hand or by a filter) that hold a cell written
 * here are listed in `hiddenRows`.
 */
export function rewriteSheet(
  xml: string,
  context: {
    strings: readonly string[] | null;
    xfs: number;
    cellsLeft: number;
    budget: WrittenBudget;
  },
): { xml: string; cells: number; hiddenRows: number[] } {
  const reader = rootOf(xml, "worksheet");
  const out: string[] = [];
  const hiddenRows: number[] = [];
  let cells = 0;
  let sheetData = 0;
  let rowNumber = 0;
  /** The position of the last cell read, row by column: the next one must lie after it. */
  let lastPosition = -1;
  eachChild(reader, (local) => {
    if (local !== "sheetData") return;
    if (++sheetData > 1) throw unreadable("two sheetData elements");
    eachChild(reader, (rowLocal) => {
      if (rowLocal !== "row") return;
      const r = reader.attribute("r");
      if (r === undefined) rowNumber++;
      else if (!/^[1-9][0-9]{0,6}$/.test(r)) throw unreadable("a row number");
      else if (Number(r) <= rowNumber) throw unreadable("rows out of order");
      else rowNumber = Number(r);
      if (rowNumber > MAX_ROW) throw unreadable("a row number");
      const row = rowNumber;
      const hidden = reader.attribute("hidden");
      let column = -1;
      let beyond = false;
      const emitted: string[] = [];
      eachChild(reader, (cellLocal) => {
        if (cellLocal !== "c") return;
        const ref = reader.attribute("r");
        let cellRow = row;
        if (ref === undefined) column++;
        else {
          const at = parseRef(ref);
          if (!at) throw unreadable("a cell reference");
          column = at.col;
          cellRow = at.row;
        }
        if (column >= MAX_COLUMN) throw unreadable("a cell reference");
        const position = cellRow * MAX_COLUMN + column;
        if (position <= lastPosition) throw unreadable("cells out of order");
        lastPosition = position;
        const style = reader.attribute("s");
        const pieces: CellPieces = {
          t: reader.attribute("t"),
          s:
            style !== undefined &&
            /^\d{1,5}$/.test(style) &&
            Number(style) < context.xfs
              ? ` s="${Number(style)}"`
              : "",
          v: undefined,
          inline: undefined,
        };
        eachChild(reader, (part) => {
          if (part === "v") {
            const text = textOf(reader);
            pieces.v = text === "" ? undefined : text;
          } else if (part === "is") {
            pieces.inline = richTextOf(reader);
          }
        });
        if (column >= COLUMNS && beyond) return;
        const place = Math.min(column, COLUMNS);
        const written = cellXml(
          `${columnLetters(place)}${cellRow}`,
          pieces,
          context.strings,
        );
        if (!written) return;
        if (column >= COLUMNS) {
          if (!written.valued) return;
          beyond = true;
        }
        if (++cells > context.cellsLeft) {
          throw new CostImportError("too_large", { limit: "cells" });
        }
        emitted.push(context.budget.spend(written.xml));
      });
      if (emitted.length > 0) {
        if (hidden === "1" || hidden === "true") hiddenRows.push(row);
        out.push(
          context.budget.spend(`<row r="${row}">`),
          ...emitted,
          "</row>",
        );
      }
    });
  });
  return {
    xml: `${XML_HEAD}<worksheet xmlns="${MAIN}"><sheetData>${out.join("")}</sheetData></worksheet>`,
    cells,
    hiddenRows,
  };
}
