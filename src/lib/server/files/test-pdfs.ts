import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createDeflate } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFRef } from "pdf-lib";

/** The width of page `n` (1-based) of the PDFs below, so that a page can be told from the others by its size. */
export const pageWidth = (n: number) => 200 + n;
export const PAGE_HEIGHT = 300;

export interface TestPdfOptions {
  /** Unreferenced filler (random bytes, so it does not compress) that makes the file larger without adding pages. */
  padBytes?: number;
  /** Put the page size on the page tree instead of on each page, as many generators do. */
  inheritSize?: boolean;
}

/** A valid PDF with `pageCount` pages of the sizes `pageWidth(n)` x `PAGE_HEIGHT`. */
export async function makePdf(
  pageCount: number,
  options: TestPdfOptions = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  for (let n = 1; n <= pageCount; n++) {
    doc.addPage([pageWidth(n), PAGE_HEIGHT]);
  }
  if (options.padBytes) {
    doc.context.register(doc.context.stream(randomBytes(options.padBytes)));
  }
  if (options.inheritSize) {
    // Every page of this file has the size of the first and gets it from the page tree.
    const tree = doc.context.lookup(
      doc.catalog.get(PDFName.of("Pages")),
      PDFDict,
    );
    tree.set(
      PDFName.of("MediaBox"),
      doc.context.obj([0, 0, pageWidth(1), PAGE_HEIGHT]),
    );
    for (const page of doc.getPages()) page.node.delete(PDFName.of("MediaBox"));
  }
  return doc.save();
}

/** A PDF that declares itself encrypted: pdf-lib refuses to open it. */
export async function encryptedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 300]);
  doc.context.trailerInfo.Encrypt = doc.context.register(
    doc.context.obj({ Filter: "Standard", V: 1, R: 2 }),
  );
  return doc.save();
}

/** Starts like a PDF and is not one. */
export const damagedPdf = (): Uint8Array =>
  new TextEncoder().encode(
    "%PDF-1.4\n1 0 obj<< /Type /Catalog >>endobj\nthis is not a pdf\n%%EOF\n",
  );

/**
 * A PDF whose page tree is a chain of `depth` nodes that each list the same child `fanOut` times, over one real page: the
 * tree is `fanOut ** depth` pages long to a reader that does not notice, and the file stays a few hundred bytes. pdf-lib's
 * `getPageCount` walked it all (4 s and 1.1 GB for 5 ** 11).
 */
export async function repeatedChildPdf(
  fanOut: number,
  depth: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([200, 300]);
  let child: PDFRef = page.ref;
  for (let level = 0; level < depth; level += 1) {
    child = doc.context.register(
      doc.context.obj({
        Type: "Pages",
        Kids: Array<PDFRef>(fanOut).fill(child),
        Count: fanOut ** (level + 1),
      }),
    );
  }
  const root = doc.context.lookup(
    doc.catalog.get(PDFName.of("Pages")),
    PDFDict,
  );
  root.set(PDFName.of("Kids"), doc.context.obj([child]));
  return doc.save({ addDefaultPage: false });
}

/** A PDF whose page tree contains itself: a node that lists its own parent as a kid. */
export async function cyclicPageTreePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 300]);
  const rootRef = doc.catalog.get(PDFName.of("Pages")) as PDFRef;
  const root = doc.context.lookup(rootRef, PDFDict);
  const kids = doc.context.lookup(root.get(PDFName.of("Kids")), PDFArray);
  kids.push(rootRef);
  return doc.save({ addDefaultPage: false });
}

/** `prefix` and then `total` bytes of spaces, deflated in one zlib stream without ever holding them all (the ratio is 1000 to 1). */
async function deflateSpaces(total: number, prefix: string): Promise<Buffer> {
  const deflate = createDeflate({ level: 9 });
  const chunks: Buffer[] = [];
  deflate.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = once(deflate, "end");
  deflate.write(prefix);
  const piece = Buffer.alloc(1 << 20, 0x20);
  for (let sent = 0; sent < total; sent += piece.length) {
    if (!deflate.write(piece)) await once(deflate, "drain");
  }
  deflate.end();
  await finished;
  return Buffer.concat(chunks);
}

/**
 * A PDF with an object stream (`/Type /ObjStm`) of `inflatedBytes` that is a few hundred KB deflated: pdf-lib inflates every
 * object stream in full when it opens the file, in memory three times over (a 400 MB one took 1.7 s and 1.3 GB).
 */
export async function deflateBombPdf(
  inflatedBytes: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 300]);
  const header = "99 0 ";
  doc.context.register(
    doc.context.stream(await deflateSpaces(inflatedBytes, `${header}\n`), {
      Type: "ObjStm",
      N: 1,
      First: header.length + 1,
      Filter: "FlateDecode",
    }),
  );
  return doc.save({ useObjectStreams: false });
}

/**
 * A valid PDF of `groups` x `perGroup` pages whose page tree is two levels deep (the root lists `groups` nodes, each lists
 * `perGroup` pages), page n (1-based, in reading order) `pageWidth(n)` wide.
 */
export async function nestedTreePdf(
  groups: number,
  perGroup: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const context = doc.context;
  const rootRef = doc.catalog.get(PDFName.of("Pages")) as PDFRef;
  const root = context.lookup(rootRef, PDFDict);
  const rootKids: PDFRef[] = [];
  let n = 0;
  for (let g = 0; g < groups; g += 1) {
    const groupRef = context.nextRef();
    const leaves: PDFRef[] = [];
    for (let p = 0; p < perGroup; p += 1) {
      n += 1;
      leaves.push(
        context.register(
          context.obj({
            Type: "Page",
            Parent: groupRef,
            MediaBox: [0, 0, pageWidth(n), PAGE_HEIGHT],
          }),
        ),
      );
    }
    context.assign(
      groupRef,
      context.obj({
        Type: "Pages",
        Parent: rootRef,
        Kids: leaves,
        Count: perGroup,
      }),
    );
    rootKids.push(groupRef);
  }
  root.set(PDFName.of("Kids"), context.obj(rootKids));
  root.set(PDFName.of("Count"), context.obj(groups * perGroup));
  // The nodes above are plain dictionaries until the file is read again: pdf-lib would not see their pages and add one.
  return doc.save({ addDefaultPage: false });
}
