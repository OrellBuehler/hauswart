import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IsolatedStats } from "#lib/server/process/isolated.ts";
import {
  createPdfReader,
  PdfBusyError,
  PdfUnreadableError,
  readPdf,
} from "./pdf-pages";
import {
  damagedPdf,
  encryptedPdf,
  makePdf,
  nestedTreePdf,
  PAGE_HEIGHT,
  pageWidth,
} from "./test-pdfs";

const sizes = async (bytes: Uint8Array) =>
  (await PDFDocument.load(bytes)).getPages().map((p) => p.getSize());
const widths = (numbers: number[]) =>
  numbers.map((n) => ({ width: pageWidth(n), height: PAGE_HEIGHT }));

async function unreadable(
  promise: Promise<unknown>,
): Promise<PdfUnreadableError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof PdfUnreadableError) return err;
    throw err;
  }
  throw new Error("expected the PDF to be unreadable");
}

describe("readPdf (in a process of its own)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("counts the pages", async () => {
    expect((await readPdf(await makePdf(1))).pageCount).toBe(1);
    expect((await readPdf(await makePdf(37))).pageCount).toBe(37);
  });

  it("does not take pages out unless it is asked to", async () => {
    expect((await readPdf(await makePdf(3))).pages).toBeNull();
  });

  it.each([
    ["one page", 3, 3, [3]],
    ["a range", 2, 5, [2, 3, 4, 5]],
    ["the first page", 1, 1, [1]],
    ["the last page", 6, 6, [6]],
    ["all pages", 1, 6, [1, 2, 3, 4, 5, 6]],
  ])("takes %s into a PDF of its own", async (_name, first, last, expected) => {
    const read = await readPdf(await makePdf(6), { first, last });
    expect(read.pageCount).toBe(6);
    expect(await sizes(read.pages!)).toEqual(widths(expected));
    expect(new TextDecoder().decode(read.pages!.subarray(0, 5))).toBe("%PDF-");
  });

  it("answers the page count and no pages for a range that reaches past the end", async () => {
    const read = await readPdf(await makePdf(4), { first: 3, last: 6 });
    expect(read).toEqual({ pageCount: 4, pages: null });
  });

  it("does not carry the rest of the file along: the pages are much smaller than a padded document", async () => {
    const source = await makePdf(10, { padBytes: 2_000_000 });
    expect(source.byteLength).toBeGreaterThan(2_000_000);
    const read = await readPdf(source, { first: 2, last: 3 });
    expect(read.pages!.byteLength).toBeLessThan(20_000);
  });

  it("keeps a page size that the page tree gives the pages", async () => {
    const read = await readPdf(await makePdf(5, { inheritSize: true }), {
      first: 4,
      last: 5,
    });
    expect(await sizes(read.pages!)).toEqual(widths([1, 1]));
  });

  it("reads a page tree that is more than one level deep, in reading order", async () => {
    const source = await nestedTreePdf(4, 6);
    const read = await readPdf(source, { first: 5, last: 8 });
    expect(read.pageCount).toBe(24);
    expect(await sizes(read.pages!)).toEqual(widths([5, 6, 7, 8]));
  });

  it("works on a large file", async () => {
    const source = await makePdf(30, { padBytes: 20 * 1024 * 1024 });
    const read = await readPdf(source, { first: 28, last: 30 });
    expect(read.pageCount).toBe(30);
    expect(await sizes(read.pages!)).toEqual(widths([28, 29, 30]));
  });

  it("runs in another process, which is gone afterwards", async () => {
    let stats: IsolatedStats | undefined;
    await readPdf(await makePdf(2), undefined, { onStats: (s) => (stats = s) });
    expect(stats!.pid).not.toBe(process.pid);
    expect(stats).toMatchObject({ killedBy: null, signal: null });
    await vi.waitFor(() => {
      expect(() => process.kill(stats!.pid, 0)).toThrow(/ESRCH/);
    });
  });

  it("reads several PDFs at once", async () => {
    const reads = await Promise.all(
      [3, 5, 7, 9, 11].map(
        async (n) => (await readPdf(await makePdf(n))).pageCount,
      ),
    );
    expect(reads).toEqual([3, 5, 7, 9, 11]);
  });

  describe("a PDF it cannot open", () => {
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
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const err = await unreadable(readPdf(await make()));
      expect(err.reason).toBe("invalid");
      // What it was is in the log, as a class name, and nothing else.
      const lines = warn.mock.calls.map((c) => JSON.parse(String(c[0])));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        event: "files.pdf_unreadable",
        reason: "invalid",
      });
      if (kind) expect(lines[0].error).toBe(kind);
      else expect(lines[0].error).toMatch(/^[A-Za-z0-9_]+$/);
    });

    it("logs nothing of the file", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const secret = "TOP-SECRET-CONTRACT-NUMBER-4711";
      const bytes = new TextEncoder().encode(
        `%PDF-1.4\n1 0 obj<< /Type /Catalog /Note (${secret}) >>endobj\n${secret}\n%%EOF\n`,
      );
      await unreadable(readPdf(bytes));
      const logged = [...warn.mock.calls, ...error.mock.calls]
        .flat()
        .join("\n");
      expect(logged).not.toContain("TOP-SECRET");
      expect(logged).not.toContain("4711");
    });
  });

  describe("when no process can be had", () => {
    it("is busy, and says so in the log, when the script is missing", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const read = createPdfReader({ candidates: ["./does-not-exist.js"] });
      await expect(read(await makePdf(1))).rejects.toBeInstanceOf(PdfBusyError);
      expect(
        error.mock.calls.map((c) => JSON.parse(String(c[0])).event),
      ).toEqual(["pdf.child_missing"]);
    });

    it("is busy when too many are waiting", async () => {
      const pdf = await makePdf(2);
      const results = await Promise.allSettled(
        Array.from({ length: 16 }, () => readPdf(pdf)),
      );
      const refused = results.filter(
        (r) => r.status === "rejected" && r.reason instanceof PdfBusyError,
      );
      // Two run, eight wait: the rest is turned away at once, and what was accepted is read.
      expect(refused.length).toBeGreaterThanOrEqual(6);
      expect(
        results.filter((r) => r.status === "fulfilled").length,
      ).toBeGreaterThanOrEqual(10);
    });
  });

  describe("the bundle of the production build", () => {
    it("reads PDFs the same way as the source does", async () => {
      const out = await mkdtemp(join(tmpdir(), "hauswart-test-pdfbundle-"));
      try {
        const build = await Bun.build({
          entrypoints: [join(import.meta.dirname, "pdf.child.ts")],
          outdir: out,
          naming: "pdf.child.js",
          target: "bun",
        });
        expect(build.success, build.logs.join("\n")).toBe(true);
        // Where a chunk of the server finds it: next to it or one level up.
        const read = createPdfReader({
          base: pathToFileURL(join(out, "chunks", "x.js")).href,
          candidates: ["./pdf.child.ts", "../pdf.child.js", "./pdf.child.js"],
        });
        const got = await read(await makePdf(6), { first: 2, last: 3 });
        expect(got.pageCount).toBe(6);
        expect(await sizes(got.pages!)).toEqual(widths([2, 3]));
        await unreadable(read(damagedPdf()));
      } finally {
        await rm(out, { recursive: true, force: true });
      }
    });
  });
});
