import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { csvBytes, xlsxBytes } from "#lib/testing/fixtures/spreadsheets.ts";
import { CostImportError } from "./errors";
import { MAX_QUEUED_JOBS, parseIsolated } from "./runner";

async function outcome(promise: Promise<unknown>) {
  const started = performance.now();
  try {
    await promise;
    return { code: "ok", details: undefined, ms: performance.now() - started };
  } catch (err) {
    if (!(err instanceof CostImportError)) throw err;
    return {
      code: err.code as string,
      details: err.details,
      ms: performance.now() - started,
    };
  }
}

/** A workbook that takes the parser a while: 5000 rows of 20 columns. */
function slowWorkbook(): Uint8Array {
  const rows: (string | number)[][] = [
    [
      "Datum",
      "Titel",
      "Betrag",
      ...Array.from({ length: 17 }, (_, i) => `X${i}`),
    ],
  ];
  for (let i = 0; i < 5_000; i++) {
    rows.push([
      "2024-01-02",
      `Eintrag ${i}`,
      i,
      ...Array.from({ length: 17 }, (_, j) => `t${i * j}`),
    ]);
  }
  return xlsxBytes([{ name: "Viel", rows }]);
}

/** Whether a process is still there. */
const alive = (pid: number) => existsSync(`/proc/${pid}`);

describe("the parser process", () => {
  const small = csvBytes([
    ["Datum", "Titel", "Betrag"],
    ["2024-01-02", "Brot", "4.50"],
  ]);

  it("answers what the file holds, and the parser's refusals as CostImportError", async () => {
    const { file, stats } = await parseIsolated({ bytes: small });
    expect(file.rows).toHaveLength(2);
    expect(stats.ms).toBeGreaterThan(0);
    const html = new TextEncoder().encode("<html></html>");
    expect((await outcome(parseIsolated({ bytes: html }))).code).toBe(
      "unsupported_type",
    );
    expect(
      await outcome(parseIsolated({ bytes: small, sheet: "Tabelle1" })),
    ).toMatchObject({ code: "unknown_sheet", details: { sheets: ["csv"] } });
  });

  it("kills a parse that takes too long, and the next one starts fresh", async () => {
    const slow = await outcome(
      parseIsolated({ bytes: slowWorkbook() }, { timeoutMs: 30 }),
    );
    expect(slow.code).toBe("timeout");
    expect(slow.ms).toBeLessThan(3000);
    const after = await parseIsolated({ bytes: small });
    expect(after.file.rows[1]!.cells).toEqual(["2024-01-02", "Brot", "4.50"]);
  }, 60_000);

  it.runIf(existsSync("/proc/self/status"))(
    "kills a parse whose memory goes past the budget: too_large, limit memory",
    async () => {
      const spawned: number[] = [];
      const original = Bun.spawn;
      const watched = ((...args: Parameters<typeof Bun.spawn>) => {
        const proc = original(...args);
        spawned.push(proc.pid);
        return proc;
      }) as typeof Bun.spawn;
      Bun.spawn = watched;
      try {
        const killed = await outcome(
          parseIsolated(
            { bytes: slowWorkbook() },
            { rssLimitBytes: 24 * 1024 * 1024, timeoutMs: 30_000 },
          ),
        );
        expect(killed).toMatchObject({
          code: "too_large",
          details: { limit: "memory" },
        });
      } finally {
        Bun.spawn = original;
      }
      // Nothing of the parse stays: its process is gone.
      expect(spawned.filter(alive)).toEqual([]);
    },
    60_000,
  );

  it("refuses with busy when too many files are waiting", async () => {
    const bytes = slowWorkbook();
    const jobs = Array.from({ length: MAX_QUEUED_JOBS + 3 }, () =>
      outcome(parseIsolated({ bytes }, { timeoutMs: 40 })),
    );
    const codes = (await Promise.all(jobs)).map((r) => r.code);
    expect(codes).toContain("busy");
    expect(codes).toContain("timeout");
    expect((await parseIsolated({ bytes: small })).file.rows).toHaveLength(2);
  }, 60_000);
});
