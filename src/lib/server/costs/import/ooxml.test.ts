import { describe, expect, it } from "vitest";
import { SHEET_NS, handmadeXlsx } from "#lib/testing/fixtures/spreadsheets.ts";
import { prepareZip } from "./container";
import { CostImportError } from "./errors";
import { readWorkbook } from "./workbook";

/*
 * A differential test: workbooks with everything a legitimate writer may vary (prefixes, quotes, white space, entities in
 * any form, CDATA, rich text with phonetic runs, rows and cells without positions, styles) are read twice, once the way
 * the importer reads them (rebuilt, then SheetJS) and once by SheetJS from the original. Both must give the same cells:
 * the rebuild changes nothing a real file means, it only takes away what SheetJS would misread.
 */

function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
  return { next, int, pick };
}

type Random = ReturnType<typeof random>;

const CHARS = [
  "a",
  "Z",
  "ä",
  "€",
  " ",
  "&",
  "<",
  ">",
  '"',
  "'",
  "\n",
  "\r\n",
  "\t",
  "1",
  ".",
  "-",
  "日",
  "😀",
];

function textOf(r: Random, max = 8): string {
  let text = "";
  const n = r.int(max + 1);
  for (let i = 0; i < n; i++) text += r.pick(CHARS);
  return text;
}

/** Text written for XML element content, each character in one of the forms XML allows for it. */
function written(r: Random, text: string, cdata = true): string {
  if (cdata && r.next() < 0.15 && !text.includes("]]>")) {
    return `<![CDATA[${text}]]>`;
  }
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const forms: string[] = [];
    if (ch === "&") forms.push("&amp;");
    else if (ch === "<") forms.push("&lt;");
    else if (ch === ">") forms.push("&gt;", ">");
    else if (ch === '"') forms.push("&quot;", '"');
    else if (ch === "'") forms.push("&apos;", "'");
    else forms.push(ch);
    // Numeric references only below 0x80: SheetJS decodes those of a formula string's value before it decodes UTF-8 and
    // turns `&#228;` into U+FFFD there; the rebuilt file writes the character itself, so the importer reads it right.
    if (code < 0x80 && ch !== "\r") {
      forms.push(`&#${code};`, `&#x${code.toString(16)};`);
    }
    out += r.pick(forms);
  }
  return out;
}

function column(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function workbook(seed: number): Uint8Array {
  const r = random(seed);
  const p = r.next() < 0.4 ? "x:" : "";
  const q = () => r.pick(['"', "'"]);
  const ws = () => r.pick(["", "", "\n", "\n  ", " "]);
  const attr = (name: string, value: string) => {
    const quote = q();
    return ` ${name}=${quote}${value}${quote}`;
  };
  const richText = (wrap: string) => {
    if (r.next() < 0.5) {
      const space = r.next() < 0.5 ? attr("xml:space", "preserve") : "";
      return `<${p}${wrap}><${p}t${space}>${written(r, textOf(r))}</${p}t></${p}${wrap}>`;
    }
    let body = "";
    const runs = 1 + r.int(3);
    for (let i = 0; i < runs; i++) {
      const props = r.next() < 0.5 ? `<${p}rPr><${p}b/></${p}rPr>` : "";
      body += `${ws()}<${p}r>${props}<${p}t>${written(r, textOf(r), false)}</${p}t></${p}r>`;
      if (r.next() < 0.2) {
        body += `<${p}rPh sb="0" eb="1"><${p}t>${written(r, textOf(r), false)}</${p}t></${p}rPh>`;
      }
    }
    return `<${p}${wrap}>${body}</${p}${wrap}>`;
  };
  const stringCount = r.int(6);
  const strings =
    stringCount === 0 && r.next() < 0.5
      ? undefined
      : `<?xml version="1.0" encoding="UTF-8"?><${p}sst xmlns${p ? `:${p.slice(0, -1)}` : ""}="${SHEET_NS}"${attr("count", String(stringCount))}>${Array.from(
          { length: stringCount },
          () => ws() + richText("si"),
        ).join("")}</${p}sst>`;
  const styles = `<styleSheet xmlns="${SHEET_NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/><xf numFmtId="164"/></cellXfs></styleSheet>`;

  let rows = "";
  let rowNumber = 0;
  const rowCount = r.int(12);
  for (let i = 0; i < rowCount; i++) {
    const numbered = r.next() < 0.8;
    rowNumber += numbered ? 1 + r.int(3) : 1;
    let cells = "";
    let col = -1;
    const cellCount = r.int(6);
    for (let j = 0; j < cellCount; j++) {
      col += 1 + r.int(3);
      // Now and then past the 64 columns (never back onto a cell: two cells in one place are refused).
      if (r.next() < 0.03) col = Math.max(col, 64 + r.int(10));
      const ref =
        r.next() < 0.85 || !numbered
          ? attr("r", `${column(col)}${rowNumber}`)
          : "";
      const style = r.next() < 0.3 ? attr("s", String(r.int(4))) : "";
      const kind = r.pick([
        "n",
        "n",
        "s",
        "inline",
        "str",
        "b",
        "e",
        "empty",
      ] as const);
      let typed = "";
      let body = "";
      switch (kind) {
        case "n":
          body = `<${p}v>${written(r, r.pick(["12", "-3.5", "1e3", "0.1", "45000", "0", "007"]), false)}</${p}v>`;
          break;
        case "s":
          if (stringCount === 0) continue;
          typed = attr("t", "s");
          body = `<${p}v>${r.int(stringCount)}</${p}v>`;
          break;
        case "inline":
          typed = attr("t", "inlineStr");
          body = richText("is");
          break;
        case "str":
          typed = attr("t", "str");
          body = `<${p}f>A1&amp;"x"</${p}f><${p}v>${written(r, textOf(r))}</${p}v>`;
          break;
        case "b":
          typed = attr("t", "b");
          body = `<${p}v>${r.pick(["1", "0", "true", "false"])}</${p}v>`;
          break;
        case "e":
          typed = attr("t", "e");
          body = `<${p}v>${r.pick(["#N/A", "#DIV/0!", "#REF!"])}</${p}v>`;
          break;
        case "empty":
          body = r.next() < 0.5 ? "" : `<${p}v></${p}v>`;
          break;
      }
      const attrs =
        r.next() < 0.5 ? `${ref}${style}${typed}` : `${typed}${style}${ref}`;
      cells += body
        ? `${ws()}<${p}c${attrs}>${body}</${p}c>`
        : `${ws()}<${p}c${attrs}/>`;
    }
    const rowAttr = numbered ? attr("r", String(rowNumber)) : "";
    rows += `${ws()}<${p}row${rowAttr}${r.next() < 0.3 ? attr("spans", "1:5") : ""}>${cells}${ws()}</${p}row>`;
  }
  const xmlns = p ? `xmlns:x="${SHEET_NS}"` : `xmlns="${SHEET_NS}"`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${p}worksheet ${xmlns}>${ws()}<${p}dimension ref="A1:Z99"/>${ws()}<${p}sheetData>${rows}${ws()}</${p}sheetData>${ws()}<${p}pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></${p}worksheet>`;
  return handmadeXlsx([{ name: `Blatt ${seed}`, xml: sheet }], {
    ...(strings === undefined ? {} : { strings }),
    styles,
  });
}

function outcome(read: () => ReturnType<typeof readWorkbook>) {
  try {
    const parsed = read();
    return { rows: parsed.rows, sheets: parsed.sheets };
  } catch (err) {
    if (err instanceof CostImportError)
      return { refused: err.code, details: err.details };
    throw err;
  }
}

describe("the rebuilt workbook reads like the original", () => {
  it("gives the same cells as SheetJS reading the original, over 400 generated workbooks", () => {
    let compared = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const bytes = workbook(seed);
      const ours = outcome(() => {
        const prepared = prepareZip(bytes);
        return readWorkbook(prepared.bytes, "xlsx", undefined, prepared.sheets);
      });
      const theirs = outcome(() => readWorkbook(bytes, "xlsx"));
      expect({ seed, ...ours }).toEqual({ seed, ...theirs });
      compared++;
    }
    expect(compared).toBe(400);
  });
});
