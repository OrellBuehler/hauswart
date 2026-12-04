import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  kindOf,
  MAX_PAGE_TREE_NODES,
  openPdf,
  PdfParseError,
} from "./pdf-core";
import {
  cyclicPageTreePdf,
  damagedPdf,
  encryptedPdf,
  makePdf,
  nestedTreePdf,
  PAGE_HEIGHT,
  pageWidth,
  repeatedChildPdf,
} from "./test-pdfs";

const sizes = async (bytes: Uint8Array) =>
  (await PDFDocument.load(bytes)).getPages().map((p) => p.getSize());

async function parseError(promise: Promise<unknown>): Promise<PdfParseError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof PdfParseError) return err;
    throw err;
  }
  throw new Error("expected the PDF to be refused");
}

describe("openPdf", () => {
  it("counts the pages", async () => {
    expect((await openPdf(await makePdf(1))).pageCount).toBe(1);
    expect((await openPdf(await makePdf(37))).pageCount).toBe(37);
  });

  it.each([
    ["one page", 3, 3, [3]],
    ["a range", 2, 5, [2, 3, 4, 5]],
    ["the first page", 1, 1, [1]],
    ["the last page", 6, 6, [6]],
    ["all pages", 1, 6, [1, 2, 3, 4, 5, 6]],
  ])("takes %s into a PDF of its own", async (_name, first, last, expected) => {
    const pdf = await openPdf(await makePdf(6));
    const out = await pdf.extract(first, last);
    expect(await sizes(out)).toEqual(
      expected.map((n) => ({ width: pageWidth(n), height: PAGE_HEIGHT })),
    );
    expect(new TextDecoder().decode(out.subarray(0, 5))).toBe("%PDF-");
  });

  it("leaves the source alone and can be asked again", async () => {
    const pdf = await openPdf(await makePdf(4));
    await pdf.extract(1, 2);
    expect(await sizes(await pdf.extract(3, 4))).toEqual([
      { width: pageWidth(3), height: PAGE_HEIGHT },
      { width: pageWidth(4), height: PAGE_HEIGHT },
    ]);
    expect(pdf.pageCount).toBe(4);
  });

  it("does not carry the rest of the file along: the pages are much smaller than a padded document", async () => {
    const source = await makePdf(10, { padBytes: 2_000_000 });
    expect(source.byteLength).toBeGreaterThan(2_000_000);
    const out = await (await openPdf(source)).extract(2, 3);
    expect(out.byteLength).toBeLessThan(20_000);
  });

  it("keeps a page size that the page tree gives the pages", async () => {
    const out = await (
      await openPdf(await makePdf(5, { inheritSize: true }))
    ).extract(4, 5);
    expect(await sizes(out)).toEqual([
      { width: pageWidth(1), height: PAGE_HEIGHT },
      { width: pageWidth(1), height: PAGE_HEIGHT },
    ]);
  });

  it.each([
    ["an encrypted file", encryptedPdf, "Encrypted"],
    ["a damaged file", async () => damagedPdf(), undefined],
    ["a text file", async () => new TextEncoder().encode("hello"), undefined],
    ["an empty file", async () => new Uint8Array(0), undefined],
    [
      "the PDF header and nothing else",
      async () => new TextEncoder().encode("%PDF-1.4\n"),
      undefined,
    ],
  ])("cannot open %s", async (_name, make, kind) => {
    const err = await parseError(openPdf(await make()));
    if (kind) expect(err.kind).toBe(kind);
    else expect(err.kind).toMatch(/^[A-Za-z0-9_]+$/);
    // Whatever the library said about the file is not in what is thrown.
    expect(err.message).toBe("The PDF cannot be opened.");
  });
});

describe("the page tree guard", () => {
  it("reads a page tree that is more than one level deep", async () => {
    const pdf = await openPdf(await nestedTreePdf(4, 6));
    expect(pdf.pageCount).toBe(24);
    expect(await sizes(await pdf.extract(5, 8))).toEqual(
      [5, 6, 7, 8].map((n) => ({ width: pageWidth(n), height: PAGE_HEIGHT })),
    );
  });

  it.each([
    ["5 ** 11 (pdf-lib takes seconds and a gigabyte for it)", 5, 11],
    ["10 ** 12 (pdf-lib would never finish)", 10, 12],
    ["2 ** 40", 2, 40],
  ])(
    "refuses a page tree that lists the same child many times: %s",
    async (_name, fanOut, depth) => {
      const bytes = await repeatedChildPdf(fanOut, depth);
      expect(bytes.byteLength).toBeLessThan(5000);
      const err = await parseError(openPdf(bytes));
      expect(err.kind).toBe("RepeatedPageTreeNode");
    },
  );

  it("refuses a page that is listed twice", async () => {
    const err = await parseError(openPdf(await repeatedChildPdf(2, 1)));
    expect(err.kind).toBe("RepeatedPageTreeNode");
  });

  it("refuses a page tree that contains itself", async () => {
    const err = await parseError(openPdf(await cyclicPageTreePdf()));
    expect(err.kind).toBe("RepeatedPageTreeNode");
  });

  it("refuses a page tree with more nodes than the budget, and reads one that is exactly at it", async () => {
    // 1 root, 4 groups and 24 pages.
    const source = await nestedTreePdf(4, 6);
    expect((await openPdf(source, { maxPageTreeNodes: 29 })).pageCount).toBe(
      24,
    );
    const err = await parseError(openPdf(source, { maxPageTreeNodes: 28 }));
    expect(err.kind).toBe("PageTreeTooLarge");
  });

  it("has a budget that is generous for real documents", () => {
    expect(MAX_PAGE_TREE_NODES).toBeGreaterThanOrEqual(50_000);
  });
});

describe("kindOf", () => {
  it.each([
    [new Error("Document is encrypted and cannot be parsed"), "Encrypted"],
    [
      new Error("Failed to parse PDF document (line:3 col:4 offset=12)"),
      "ParseFailure",
    ],
    [new RangeError("Maximum call stack size exceeded."), "StackOverflow"],
    [new TypeError("x is not a function"), "TypeError"],
    ["a string", "NonError"],
    [null, "NonError"],
  ])("names %j as %s", (error, kind) => {
    expect(kindOf(error)).toBe(kind);
  });

  it("never lets text of the file into a name", () => {
    const err = new PdfParseError("Some (secret) text of the file");
    expect(err.kind).toBe("Unknown");
    expect(err.message).not.toContain("secret");
  });
});
