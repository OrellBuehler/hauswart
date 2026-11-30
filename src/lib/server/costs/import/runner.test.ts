import { afterAll, describe, expect, it } from "vitest";
import { csvBytes, xlsxBytes } from "#lib/testing/fixtures/spreadsheets.ts";
import { CostImportError } from "./errors";
import {
  MAX_QUEUED_JOBS,
  parseInWorker,
  shutdownImportWorkers,
} from "./runner";

afterAll(() => shutdownImportWorkers());

async function outcome(promise: Promise<unknown>) {
  const started = performance.now();
  try {
    await promise;
    return { code: "ok", ms: performance.now() - started };
  } catch (err) {
    if (!(err instanceof CostImportError)) throw err;
    return { code: err.code as string, ms: performance.now() - started };
  }
}

/** A workbook that takes the worker a while: 10000 rows of 20 columns. */
function slowWorkbook(): Uint8Array {
  const rows: (string | number)[][] = [
    [
      "Datum",
      "Titel",
      "Betrag",
      ...Array.from({ length: 17 }, (_, i) => `X${i}`),
    ],
  ];
  for (let i = 0; i < 10_000; i++) {
    rows.push([
      "2024-01-02",
      `Eintrag ${i}`,
      i,
      ...Array.from({ length: 17 }, (_, j) => `t${i * j}`),
    ]);
  }
  return xlsxBytes([{ name: "Viel", rows }]);
}

describe("the parse worker", () => {
  const small = csvBytes([
    ["Datum", "Titel", "Betrag"],
    ["2024-01-02", "Brot", "4.50"],
  ]);

  it("answers what the file holds, and the worker's refusals as CostImportError", async () => {
    const parsed = await parseInWorker({ bytes: small });
    expect(parsed.rows).toHaveLength(2);
    const html = new TextEncoder().encode("<html></html>");
    expect((await outcome(parseInWorker({ bytes: html }))).code).toBe(
      "unsupported_type",
    );
  });

  it("abandons a parse that takes too long, and the next one gets a fresh worker", async () => {
    const slow = await outcome(parseInWorker({ bytes: slowWorkbook() }, 30));
    expect(slow.code).toBe("timeout");
    expect(slow.ms).toBeLessThan(3000);
    const after = await parseInWorker({ bytes: small });
    expect(after.rows[1]!.cells).toEqual(["2024-01-02", "Brot", "4.50"]);
  }, 60_000);

  it("refuses with busy when too many files are waiting", async () => {
    const bytes = slowWorkbook();
    const jobs = Array.from({ length: MAX_QUEUED_JOBS + 3 }, () =>
      outcome(parseInWorker({ bytes }, 20)),
    );
    const codes = (await Promise.all(jobs)).map((r) => r.code);
    expect(codes).toContain("busy");
    expect(codes).toContain("timeout");
    expect((await parseInWorker({ bytes: small })).rows).toHaveLength(2);
  }, 60_000);
});
