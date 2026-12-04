import { ParseSpeeds, PDFDocument, PDFPageTree, type PDFObject } from "pdf-lib";

/**
 * Reading a PDF's page count and copying some of its pages into a PDF of their own (pdf-lib, no rendering). **This runs in
 * the child process of `pdf-pages.ts` (`pdf.child.ts`), never in the server**: pdf-lib has no bounds of its own, so a hostile
 * file can take all the time and memory there is (a page tree that lists the same child many times, a deflate bomb in an
 * object stream). The walk of the page tree below is a cheap guard that refuses the first kind at once instead of at the
 * limits of the process; the limits are what holds for everything else.
 *
 * A PDF it cannot open (encrypted, damaged, nothing that looks like pages, a page tree that is not a tree) is a `PdfParseError`.
 */

export class PdfParseError extends Error {
  override name = "PdfParseError";
  /** What went wrong, as a token that is safe to log: the class name of what pdf-lib threw, or a name of ours. */
  readonly kind: string;
  constructor(kind: string, options?: { cause?: unknown }) {
    super("The PDF cannot be opened.", options);
    this.kind = /^[A-Za-z0-9_]{1,64}$/.test(kind) ? kind : "Unknown";
  }
}

/**
 * What kind of thing went wrong, as a token for the log: never the message, which may carry what is in the file. pdf-lib's
 * errors are plain `Error`s (its ES5 classes lose their own), so the message is read here, and only ever to pick one of these
 * names; anything else is the class name of the error.
 */
export function kindOf(err: unknown): string {
  if (!(err instanceof Error)) return "NonError";
  if (/encrypted/i.test(err.message)) return "Encrypted";
  if (/failed to parse pdf document/i.test(err.message)) return "ParseFailure";
  if (err instanceof RangeError && /call stack/i.test(err.message)) {
    return "StackOverflow";
  }
  const name = err.constructor?.name ?? err.name;
  return name === "Object" ? "Unknown" : name;
}

/** The most nodes (page tree nodes and pages together) of a page tree that is walked; a longer one is no manual. */
export const MAX_PAGE_TREE_NODES = 100_000;

/**
 * Walks the page tree once, each node at most once (a node reached a second time is a repeated child or a cycle), and refuses
 * a tree of more than `maxNodes` nodes. After that the walks pdf-lib makes (`getPageCount`, `getPages`, `copyPages`) are
 * linear. An explicit stack, so that depth costs no call stack.
 */
function assertPlainPageTree(doc: PDFDocument, maxNodes: number): void {
  const root = doc.catalog.Pages() as unknown;
  if (!(root instanceof PDFPageTree)) throw new PdfParseError("NoPageTree");
  const seen = new Set<PDFObject>([root]);
  const stack: PDFPageTree[] = [root];
  let nodes = 1;
  while (stack.length > 0) {
    const tree = stack.pop() as PDFPageTree;
    const kids = tree.Kids();
    for (let i = 0; i < kids.size(); i += 1) {
      const entry = kids.get(i);
      if (seen.has(entry)) throw new PdfParseError("RepeatedPageTreeNode");
      seen.add(entry);
      nodes += 1;
      if (nodes > maxNodes) throw new PdfParseError("PageTreeTooLarge");
      const kid = doc.context.lookup(entry);
      if (kid instanceof PDFPageTree) stack.push(kid);
    }
  }
}

export interface OpenPdf {
  pageCount: number;
  /** A PDF of the pages `first` to `last` (1-based, both included) of this one. */
  extract(first: number, last: number): Promise<Uint8Array>;
}

export async function openPdf(
  bytes: Uint8Array,
  options: { maxPageTreeNodes?: number } = {},
): Promise<OpenPdf> {
  let source: PDFDocument;
  let pageCount: number;
  try {
    // Encrypted files are refused (pdf-lib would read their still encrypted content as garbage). Nothing here has an event
    // loop to share: do not pause between objects.
    source = await PDFDocument.load(bytes, {
      updateMetadata: false,
      parseSpeed: ParseSpeeds.Fastest,
    });
    assertPlainPageTree(
      source,
      options.maxPageTreeNodes ?? MAX_PAGE_TREE_NODES,
    );
    pageCount = source.getPageCount();
  } catch (cause) {
    if (cause instanceof PdfParseError) throw cause;
    throw new PdfParseError(kindOf(cause), { cause });
  }
  // pdf-lib reads a file that is no PDF at all as one without pages.
  if (pageCount < 1) throw new PdfParseError("NoPages");
  return {
    pageCount,
    async extract(first, last) {
      const indices = Array.from(
        { length: last - first + 1 },
        (_, i) => first - 1 + i,
      );
      try {
        const target = await PDFDocument.create({ updateMetadata: false });
        for (const page of await target.copyPages(source, indices)) {
          target.addPage(page);
        }
        return await target.save();
      } catch (cause) {
        throw new PdfParseError(kindOf(cause), { cause });
      }
    },
  };
}
