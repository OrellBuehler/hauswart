import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  csvBytes,
  xlsWithUnknownRecords,
  xlsxBytes,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { CostImportError } from "./errors";
import { parseFile } from "./parse";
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

/** Whether a process still runs (a dead one waiting to be reaped is a zombie, `Z`, in /proc until the server reaps it). */
function alive(pid: number): boolean {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return false;
    throw err;
  }
  return (
    stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z"
  );
}

/** Blocks this thread, and with it the server's event loop and every timer of the runner. */
function block(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // busy
  }
}

/** Runs `fn` with `Bun.spawn` watched: the processes it starts and the options they get. */
type Spawned = { pid: number; cmd: string[]; stderr: unknown }[];

async function watchingSpawn<T>(fn: (spawned: Spawned) => Promise<T>): Promise<{
  result: T;
  spawned: { pid: number; cmd: string[]; stderr: unknown }[];
}> {
  const spawned: { pid: number; cmd: string[]; stderr: unknown }[] = [];
  const original = Bun.spawn;
  Bun.spawn = ((cmd: string[], options: { stderr?: unknown }) => {
    const proc = original(cmd, options as never);
    spawned.push({ pid: proc.pid, cmd, stderr: options.stderr });
    return proc;
  }) as typeof Bun.spawn;
  try {
    return { result: await fn(spawned), spawned };
  } finally {
    Bun.spawn = original;
  }
}

/** The parser's stdin: a length, the JSON header, the file. */
function parserInput(bytes: Uint8Array, header: object): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + head.length + bytes.length);
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  out.set(bytes, 4 + head.length);
  return out;
}

const CHILD = fileURLToPath(new URL("./parser.child.ts", import.meta.url));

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

  it("prints nothing: SheetJS's chatter never leaves the parser, and the runner does not take the parser's stderr", async () => {
    const chatty = xlsWithUnknownRecords(
      [
        {
          name: "Kosten",
          rows: [
            ["Datum", "Betrag"],
            ["2024-01-02", 5],
          ],
        },
      ],
      200,
    );
    // Read here, SheetJS prints a line per unknown record.
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      parseFile({ bytes: chatty });
      expect(printed.mock.calls.length).toBeGreaterThanOrEqual(200);
    } finally {
      printed.mockRestore();
    }
    const child = Bun.spawn([process.execPath, "--smol", CHILD], {
      stdin: parserInput(chatty, { bytes: chatty.length }),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(err).toBe("");
    expect(JSON.parse(out)).toMatchObject({ ok: true });
    const { spawned } = await watchingSpawn(() =>
      parseIsolated({ bytes: chatty }),
    );
    expect(spawned.map((s) => s.stderr)).toEqual(["ignore"]);
  }, 60_000);

  it("starts the parser under the kernel's limits on data and CPU time, set by the shell before it runs", async () => {
    const { spawned } = await watchingSpawn(() =>
      parseIsolated({ bytes: small }),
    );
    expect(spawned).toHaveLength(1);
    const [shell, flag, script, bun] = spawned[0]!.cmd;
    expect([shell, flag, bun]).toEqual(["/bin/sh", "-c", process.execPath]);
    expect(script).toMatch(
      /^ulimit -S -t 10 && ulimit -H -t 12 && ulimit -d 3145728 \|\| exit 97; exec "\$0" "\$@"$/,
    );
    // A shell that cannot set them refuses to run the parser at all: busy, never an unbounded parse.
    const refused = await outcome(
      parseIsolated({ bytes: small }, { dataLimitBytes: -1024 }),
    );
    expect(refused.code).toBe("busy");
  });

  it("ends without a word when its input stops before the file does (the server is gone)", async () => {
    const child = Bun.spawn([process.execPath, "--smol", CHILD], {
      stdin: parserInput(small, { bytes: small.length + 10 }),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect([out, err, code]).toEqual(["", "", 3]);
  });

  it("allows one parse per person at a time: a second one is busy at once, another person's runs", async () => {
    const bytes = slowWorkbook();
    const first = outcome(
      parseIsolated({ bytes }, { owner: "a", timeoutMs: 200 }),
    );
    const second = await outcome(
      parseIsolated({ bytes: small }, { owner: "a" }),
    );
    expect(second.code).toBe("busy");
    expect(second.ms).toBeLessThan(50);
    const other = outcome(parseIsolated({ bytes: small }, { owner: "b" }));
    expect((await first).code).toBe("timeout");
    expect((await other).code).toBe("ok");
    expect(
      (await outcome(parseIsolated({ bytes: small }, { owner: "a" }))).code,
    ).toBe("ok");
  }, 60_000);

  it.runIf(existsSync("/proc/self/status"))(
    "holds the memory and the time bound while the server's event loop is blocked: the parser watches itself",
    async () => {
      for (const [limits, expected] of [
        [
          { rssLimitBytes: 64 * 1024 * 1024, timeoutMs: 30_000 },
          { code: "too_large", details: { limit: "memory" } },
        ],
        [{ timeoutMs: 300 }, { code: "timeout" }],
      ] as const) {
        const { result, spawned } = await watchingSpawn(async (started) => {
          const parse = outcome(
            parseIsolated({ bytes: slowWorkbook() }, limits),
          );
          // Let the parser start, then hold the event loop for 1.5 s: no timer of the runner can fire.
          await Bun.sleep(150);
          block(1500);
          const goneWhileBlocked = started.every((s) => !alive(s.pid));
          return { parse: await parse, goneWhileBlocked };
        });
        expect(result.parse).toMatchObject(expected);
        expect(result.goneWhileBlocked).toBe(true);
        expect(spawned.filter((s) => alive(s.pid))).toEqual([]);
      }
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
