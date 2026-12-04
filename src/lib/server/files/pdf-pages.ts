import { z } from "zod";
import type { PageRange } from "#lib/api/schemas/attachments.ts";
import {
  createIsolatedRunner,
  IsolatedError,
  type IsolatedLimits,
  type IsolatedRunOptions,
} from "#lib/server/process/isolated.ts";

/**
 * Reading a PDF's page count and copying some of its pages into a PDF of their own, **in a process of its own** (pdf-lib, no
 * rendering): pdf-lib has no bounds, so a hostile file (a page tree that lists the same child many times, a deflate bomb in
 * an object stream) could block the event loop for seconds and take gigabytes. `pdf.child.ts` does the work (`pdf-core.ts`)
 * under the limits of `isolated.ts`; nothing in the server imports pdf-lib. A PDF it cannot open (encrypted, damaged,
 * nothing that looks like pages, too heavy to read within the limits) is a `PdfUnreadableError`; a server that has no place
 * for another job (the queue is full, or the child cannot be started) is a `PdfBusyError`.
 */

export class PdfUnreadableError extends Error {
  override name = "PdfUnreadableError";
  constructor(
    /** Why, for the log: `invalid` (the file), `timeout`, `memory` (the file was too heavy) or `failed` (the process). */
    readonly reason: "invalid" | "timeout" | "memory" | "failed",
    cause?: unknown,
  ) {
    super("The PDF cannot be opened.", { cause });
  }
}

export class PdfBusyError extends Error {
  override name = "PdfBusyError";
  constructor() {
    super("Too many PDFs are being read at the moment.");
  }
}

export interface PdfRead {
  /** The pages of the whole PDF. */
  pageCount: number;
  /** A PDF of the pages asked for; null when none were asked for or the range reaches past the end. */
  pages: Uint8Array | null;
}

/**
 * What one read may take. A manual of 25 MiB (the largest file) opens in well under a second and 200 MB; the pdf-lib worst
 * case (hundreds of thousands of small objects) takes several seconds and a gigabyte, and is refused.
 */
export const PDF_LIMITS: IsolatedLimits = {
  timeoutMs: 8000,
  rssBytes: 768 * 1024 * 1024,
  dataBytes: 3 * 1024 * 1024 * 1024,
  cpuSeconds: 10,
  /** Pages cut out of a 25 MiB file, and the answer's frame. */
  outputBytes: 40 * 1024 * 1024,
};

/** What the child answers, checked before the server uses it. */
const answerSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    pageCount: z.number().int().min(1).max(10_000_000),
    pages: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum(["unreadable", "memory"]),
    failure: z.string().max(64).optional(),
  }),
]);

/** A class name the child reports, if it is one; anything else could carry text from the file. */
const kindToken = (kind: string | undefined) =>
  kind !== undefined && /^[A-Za-z0-9_]{1,64}$/.test(kind) ? kind : undefined;

export interface PdfReaderConfig {
  /** The module the candidates are relative to (default: this one). */
  base?: string;
  /** Where the script of the child may be (default: the source next to this module, then the production bundle). */
  candidates?: string[];
}

export interface ReadPdfOptions {
  /** Limits for this read instead of `PDF_LIMITS` (tests make them small). */
  limits?: Partial<IsolatedLimits>;
  onStats?: IsolatedRunOptions["onStats"];
  serverWatch?: boolean;
}

export function createPdfReader(config: PdfReaderConfig = {}) {
  const runner = createIsolatedRunner({
    name: "pdf",
    base: config.base ?? import.meta.url,
    // The source in a checkout and in tests; `bun run build` writes build/server/pdf.child.js, one level up from a chunk
    // of the server or next to it.
    candidates: config.candidates ?? [
      "./pdf.child.ts",
      "../pdf.child.js",
      "./pdf.child.js",
    ],
    limits: PDF_LIMITS,
    maxConcurrent: 2,
    maxQueued: 8,
  });

  /**
   * Reads `bytes` in the child process: the page count and, when `range` is given and lies within the pages, a PDF of those
   * pages. Rejects with `PdfUnreadableError` or `PdfBusyError`; whatever the file does, this returns within
   * `limits.timeoutMs` plus a moment and holds no more than `limits.rssBytes` of the machine's memory.
   */
  return async function readPdf(
    bytes: Uint8Array,
    range?: PageRange,
    options: ReadPdfOptions = {},
  ): Promise<PdfRead> {
    let answer;
    try {
      answer = await runner.run(range ?? {}, bytes, {
        limits: options.limits,
        onStats: options.onStats,
        serverWatch: options.serverWatch,
      });
    } catch (err) {
      if (!(err instanceof IsolatedError)) throw err;
      if (err.failure === "busy") throw new PdfBusyError();
      const reason = err.failure === "failed" ? "failed" : err.failure;
      logUnreadable(reason);
      throw new PdfUnreadableError(reason, err);
    }
    const parsed = answerSchema.safeParse(answer.header);
    if (!parsed.success) {
      logUnreadable("failed");
      throw new PdfUnreadableError("failed");
    }
    const message = parsed.data;
    if (!message.ok) {
      const reason = message.code === "memory" ? "memory" : "invalid";
      logUnreadable(reason, kindToken(message.failure));
      throw new PdfUnreadableError(reason);
    }
    return {
      pageCount: message.pageCount,
      pages: message.pages ? answer.body : null,
    };
  };
}

/** What happened to a PDF that could not be read, by name only: never its content, never the message of the library. */
function logUnreadable(reason: string, error?: string): void {
  console.warn(
    JSON.stringify({
      event: "files.pdf_unreadable",
      reason,
      ...(error === undefined ? {} : { error }),
    }),
  );
}

export const readPdf = createPdfReader();
