import { afterEach, describe, expect, it, vi } from "vitest";
import type { IsolatedStats } from "#lib/server/process/isolated.ts";
import { PdfUnreadableError, readPdf } from "./pdf-pages";
import {
  cyclicPageTreePdf,
  deflateBombPdf,
  makePdf,
  repeatedChildPdf,
} from "./test-pdfs";

const MIB = 1024 * 1024;

/**
 * Ended for its memory: by the server's watchdog or, as often, by the child's own thread (faster, and a SIGKILL of its own).
 */
const diedOfMemory = (stats: IsolatedStats) =>
  stats.killedBy === "memory" || stats.signal === "SIGKILL";

/** The longest the event loop of this process was kept from running while a read went on. */
function watchEventLoop(everyMs = 10) {
  let last = performance.now();
  let worst = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - everyMs);
    last = now;
  }, everyMs);
  return {
    stop() {
      clearInterval(timer);
      return worst;
    },
  };
}

/** Reads `bytes`, which must be refused, and reports how it went for the server. */
async function refused(
  bytes: Uint8Array,
  limits?: { timeoutMs?: number; rssBytes?: number },
) {
  const rssBefore = process.memoryUsage().rss;
  const loop = watchEventLoop();
  const started = performance.now();
  let stats: IsolatedStats | undefined;
  let error: unknown;
  try {
    await readPdf(
      bytes,
      { first: 1, last: 1 },
      { limits, onStats: (s) => (stats = s) },
    );
  } catch (err) {
    error = err;
  }
  const ms = performance.now() - started;
  const lag = loop.stop();
  expect(error).toBeInstanceOf(PdfUnreadableError);
  return {
    error: error as PdfUnreadableError,
    ms,
    lag,
    rssGrowth: process.memoryUsage().rss - rssBefore,
    stats: stats!,
  };
}

describe("hostile PDFs cannot stall or exhaust the server", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a page tree that lists the same child many times is refused at once, not walked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // 10 ** 9 pages to a reader that walks it; pdf-lib needed seconds and gigabytes for 5 ** 11.
    const bytes = await repeatedChildPdf(10, 9);
    expect(bytes.byteLength).toBeLessThan(2000);
    const result = await refused(bytes);
    expect(result.error.reason).toBe("invalid");
    expect(result.ms).toBeLessThan(5000);
    expect(result.lag).toBeLessThan(1000);
    expect(result.rssGrowth).toBeLessThan(300 * MIB);
    expect(result.stats.killedBy).toBeNull();
    expect(result.stats.peakRssKb! / 1024).toBeLessThan(300);
    expect(warn.mock.calls.map((c) => JSON.parse(String(c[0])))).toEqual([
      {
        event: "files.pdf_unreadable",
        reason: "invalid",
        error: "RepeatedPageTreeNode",
      },
    ]);
  });

  it("a page tree that contains itself is refused", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await refused(await cyclicPageTreePdf());
    expect(result.error.reason).toBe("invalid");
    expect(result.ms).toBeLessThan(5000);
  });

  it("a deflate bomb in an object stream is stopped at the memory limit of the process, whatever the guard says", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // 300 MB inflated, a few hundred KB in the file, against a limit of 256 MiB: pdf-lib holds about twice what it inflates.
    const bytes = await deflateBombPdf(300 * MIB);
    expect(bytes.byteLength).toBeLessThan(2 * MIB);
    const result = await refused(bytes, { rssBytes: 256 * MIB });
    expect(result.error.reason).toBe("memory");
    expect(diedOfMemory(result.stats)).toBe(true);
    expect(result.ms).toBeLessThan(8000);
    expect(result.lag).toBeLessThan(1000);
    // What the process took is its own; the server's memory did not follow.
    expect(result.rssGrowth).toBeLessThan(300 * MIB);
    expect(result.stats.peakRssKb! / 1024).toBeLessThan(600);
    await vi.waitFor(() => {
      expect(() => process.kill(result.stats.pid, 0)).toThrow(/ESRCH/);
    });
  });

  it("the same bomb under the limits of production", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bytes = await deflateBombPdf(640 * MIB);
    const result = await refused(bytes);
    expect(result.error.reason).toBe("memory");
    expect(diedOfMemory(result.stats)).toBe(true);
    expect(result.ms).toBeLessThan(10_000);
    expect(result.lag).toBeLessThan(1000);
    expect(result.rssGrowth).toBeLessThan(400 * MIB);
    // The budget is 768 MiB; a little over is the time the watchdog needs to notice.
    expect(result.stats.peakRssKb! / 1024).toBeLessThan(1400);
  });

  it("a read that was refused does not hurt the next one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await refused(await repeatedChildPdf(10, 9));
    expect((await readPdf(await makePdf(3))).pageCount).toBe(3);
  });
});
