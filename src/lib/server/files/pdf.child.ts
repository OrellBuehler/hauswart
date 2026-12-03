import { readJob, startWatchdog, writeAnswer } from "../process/isolated-child";
import { kindOf, openPdf, PdfParseError } from "./pdf-core";

/*
 * The PDF process: reads one PDF from stdin (the job: a frame whose header is `{first, last}` or `{}` and whose body is the
 * file), answers on stdout with a frame and exits. The server starts a fresh one per request (`pdf-pages.ts`) under the
 * limits of `isolated.ts`; the process watches its own memory and time on a thread of its own besides. The answer is
 * `{ok: true, pageCount, pages}` (the body holds the extracted pages when `pages` is true: asked for, and within the
 * page count) or `{ok: false, code, failure?}` with `failure` the class name of what went wrong, for the server's log.
 * Imports stay relative: the script is bundled on its own for the production build (scripts/build-pdf-child.ts).
 */

interface Range {
  first: number;
  last: number;
}

function rangeOf(header: unknown): Range | null {
  const { first, last } = (header ?? {}) as { first?: unknown; last?: unknown };
  if (first === undefined && last === undefined) return null;
  if (
    typeof first === "number" &&
    typeof last === "number" &&
    Number.isInteger(first) &&
    Number.isInteger(last) &&
    first >= 1 &&
    last >= first
  ) {
    return { first, last };
  }
  throw new TypeError("The range is not one.");
}

async function main(): Promise<void> {
  startWatchdog();
  const { header, body } = await readJob();
  try {
    const range = rangeOf(header);
    const pdf = await openPdf(body);
    if (range && range.last <= pdf.pageCount) {
      const pages = await pdf.extract(range.first, range.last);
      await writeAnswer(
        { ok: true, pageCount: pdf.pageCount, pages: true },
        pages,
      );
    } else {
      await writeAnswer({ ok: true, pageCount: pdf.pageCount, pages: false });
    }
  } catch (error) {
    // JavaScriptCore answers an allocation the data limit refuses with this error.
    if (error instanceof RangeError && /out of memory/i.test(error.message)) {
      await writeAnswer({ ok: false, code: "memory" });
      return;
    }
    await writeAnswer({
      ok: false,
      code: "unreadable",
      failure: error instanceof PdfParseError ? error.kind : kindOf(error),
    });
  }
}

await main();
// Nothing of the library may keep this process alive once the answer is written.
process.exit(0);
