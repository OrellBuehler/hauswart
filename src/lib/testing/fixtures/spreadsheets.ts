import { strToU8, zipSync } from "fflate";

const NS = "http://schemas.openxmlformats.org";
const PART = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/** An .xlsx file with one sheet of texts and numbers. */
export function xlsxBytes(
  name: string,
  rows: (string | number)[][],
): Uint8Array {
  const cells = (row: (string | number)[]) =>
    row
      .map((v) =>
        typeof v === "number"
          ? `<c><v>${v}</v></c>`
          : `<c t="inlineStr"><is><t>${v}</t></is></c>`,
      )
      .join("");
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${PART}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${PART}.worksheet+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetData>${rows
      .map((row) => `<row>${cells(row)}</row>`)
      .join("")}</sheetData></worksheet>`,
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)]),
    ),
  );
}

/** CSV text as bytes: `;` and a byte order mark, like the hauswart export. */
export function csvBytes(
  rows: readonly (readonly (string | number | null)[])[],
): Uint8Array {
  const quote = (v: string | number | null) => {
    const text = String(v ?? "");
    return /["\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return strToU8(
    "\uFEFF" + rows.map((r) => r.map(quote).join(";")).join("\r\n"),
  );
}
