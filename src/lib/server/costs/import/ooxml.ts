import { CostImportError } from "./errors";
import { IMPORT_LIMITS } from "./limits";
import { CLOSE, END, OPEN, TEXT, XmlReader, escapeXml } from "./xml";

/*
 * The parts of an xlsx that are read, read with our own strict reader (`xml.ts`) and written anew: nothing of the upload's
 * markup reaches SheetJS, only elements and attributes we emit with values we escaped. SheetJS reads XML with regular
 * expressions (a `sheetData` ends at the first `</x:sheetData>` whatever its prefix, a tag pattern cannot cross a `<`, a
 * `<sheetData>` inside a comment counts), so any text copied from the upload could make it see elements we never saw.
 */

export const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const XML_HEAD =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The most columns the importer reads; a value further right is all it needs to know of a row (`too_many_columns`). */
const COLUMNS = IMPORT_LIMITS.columns;
const MAX_COLUMN = 16_384;
const MAX_ROW = 1_048_576;
/** How deep elements inside a shared or inline string are followed (a run and its properties need two). */
const MAX_TEXT_DEPTH = 16;

const unreadable = (reason: string) =>
  new CostImportError("unreadable", {}, `The file is damaged: ${reason}`);

/** Opens a part: its document element must have this local name. */
function rootOf(xml: string, local: string): XmlReader {
  const reader = new XmlReader(xml);
  for (;;) {
    const token = reader.next();
    if (token === END) throw unreadable(`no ${local} element`);
    if (token !== OPEN) continue;
    if (reader.local !== local) throw unreadable(`no ${local} element`);
    return reader;
  }
}

/** Calls `child` for every element directly inside the one just opened; elements it does not read are skipped. */
function eachChild(reader: XmlReader, child: (local: string) => void): void {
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
      const local = reader.local;
      child(local);
      // A child that was not read to its end is skipped.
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
          rid: reader.attribute("id") ?? "",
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
  const reader = rootOf(xml, "Relationships");
  eachChild(reader, (local) => {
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
  });
  return out;
}

/** The styles reduced to what tells dates and percentages apart, written anew: number formats and cell formats. */
export function rewriteStyles(xml: string): { xml: string; xfs: number } {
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
          `<numFmt numFmtId="${Number(id)}" formatCode="${escapeXml(code)}"/>`,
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
          /^\d{1,5}$/.test(id) ? `<xf numFmtId="${Number(id)}"/>` : "<xf/>",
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
export function rewriteStrings(xml: string): { xml: string; texts: string[] } {
  const reader = rootOf(xml, "sst");
  const texts: string[] = [];
  eachChild(reader, (local) => {
    if (local !== "si") return;
    if (texts.length >= IMPORT_LIMITS.strings) {
      throw new CostImportError("too_large", { limit: "strings" });
    }
    texts.push(richTextOf(reader));
  });
  const body = texts.map((t) => `<si><t>${escapeXml(t)}</t></si>`).join("");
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

interface CellPieces {
  t: string | undefined;
  s: string;
  v: string | undefined;
  inline: string | undefined;
}

/**
 * The `<c>` written for SheetJS, or null for a cell SheetJS would skip, and whether it holds a value. Types the importer
 * reads: shared and inline strings, formula strings, booleans, errors, numbers; an ISO date cell (`t="d"`) becomes the
 * calendar date as written (an offset such as `+02:00` never moves it to another day).
 */
function cellXml(
  ref: string,
  cell: CellPieces,
  strings: readonly string[] | null,
): { xml: string; valued: boolean } | null {
  const s = cell.s;
  const inline = (text: string) => ({
    xml: `<c r="${ref}"${s} t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`,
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
      const index = Number.parseInt(cell.v, 10);
      const text =
        strings && Number.isInteger(index) && index >= 0
          ? strings[index]
          : undefined;
      if (text === undefined) return error("#REF!");
      return {
        xml: `<c r="${ref}"${s} t="s"><v>${index}</v></c>`,
        valued: text.trim() !== "",
      };
    }
    case "str": {
      const text = cell.v ?? "";
      return {
        xml: `<c r="${ref}"${s} t="str"><v>${escapeXml(text)}</v></c>`,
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
        xml: `<c r="${ref}"${s} t="e"><v>${escapeXml(cell.v ?? "")}</v></c>`,
        valued: true,
      };
    case "d": {
      const date = ISO_DATE.exec((cell.v ?? "").trim().slice(0, 64));
      return date ? inline(date[1]!) : error("#VALUE!");
    }
    case undefined:
    case "n":
      if (cell.v === undefined || cell.v === "") return null;
      return {
        xml: `<c r="${ref}"${s}><v>${escapeXml(cell.v)}</v></c>`,
        valued: true,
      };
    default:
      return null;
  }
}

/**
 * A worksheet written anew from its cells: a fixed document element, one `sheetData`, and for every cell only its
 * position (`r`, computed here), its style (`s`, when it names a cell format) and its value. Cells right of the first
 * `COLUMNS` columns are reduced to the first one per row that holds a value, placed in the first column beyond them, so
 * the importer still refuses the row (`too_many_columns`) while SheetJS never builds a row thousands of cells wide.
 * Everything outside `sheetData` (hyperlinks, merges, validations, ...) is never read. A second `sheetData` is refused.
 */
export function rewriteSheet(
  xml: string,
  context: {
    strings: readonly string[] | null;
    xfs: number;
    cellsLeft: number;
  },
): { xml: string; cells: number } {
  const reader = rootOf(xml, "worksheet");
  const out: string[] = [];
  let cells = 0;
  let sheetData = 0;
  let rowNumber = 0;
  eachChild(reader, (local) => {
    if (local !== "sheetData") return;
    if (++sheetData > 1) throw unreadable("two sheetData elements");
    eachChild(reader, (rowLocal) => {
      if (rowLocal !== "row") return;
      const r = reader.attribute("r");
      if (r === undefined) rowNumber++;
      else {
        if (!/^[1-9][0-9]{0,6}$/.test(r) || Number(r) > MAX_ROW) {
          throw unreadable("a row number");
        }
        rowNumber = Number(r);
      }
      const row = rowNumber;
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
        emitted.push(written.xml);
      });
      if (emitted.length > 0) {
        out.push(`<row r="${row}">${emitted.join("")}</row>`);
      }
    });
  });
  return {
    xml: `${XML_HEAD}<worksheet xmlns="${MAIN}"><sheetData>${out.join("")}</sheetData></worksheet>`,
    cells,
  };
}
