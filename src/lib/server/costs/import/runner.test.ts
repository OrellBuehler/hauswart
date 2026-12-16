import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  csvBytes,
  xlsWithUnknownRecords,
  xlsxBytes,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { CostImportError } from "./errors";
import { parseFile } from "./parse";
import {
  MAX_QUEUED_JOBS,
  parseIsolated,
  parserAnswerSchema,
  parserCommand,
  type ParseStats,
} from "./runner";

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

/**
 * Blocks this thread, and with it the server's event loop and every timer of the runner, until `done` or `maxMs`: whatever
 * happens meanwhile, the runner did not do. Answers whether `done` came first.
 */
function blockUntil(done: () => boolean, maxMs: number): boolean {
  const until = performance.now() + maxMs;
  while (performance.now() < until) {
    if (done()) return true;
  }
  return done();
}

type Spawned = {
  pid: number;
  cmd: string[];
  stderr: unknown;
  cwd: unknown;
  env: Record<string, string> | undefined;
}[];

/** Runs `fn` with `Bun.spawn` watched: the processes it starts and the options they get. */
async function watchingSpawn<T>(
  fn: (spawned: Spawned) => Promise<T>,
  rewrite: (cmd: string[]) => string[] = (cmd) => cmd,
): Promise<{ result: T; spawned: Spawned }> {
  const spawned: Spawned = [];
  const original = Bun.spawn;
  Bun.spawn = ((
    cmd: string[],
    options: { stderr?: unknown; cwd?: unknown; env?: Record<string, string> },
  ) => {
    const proc = original(rewrite(cmd), options as never);
    spawned.push({
      pid: proc.pid,
      cmd,
      stderr: options.stderr,
      cwd: options.cwd,
      env: options.env,
    });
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
    // Ended by a timer, not by finishing: far less than a parse of this file would take on any machine.
    expect(slow.ms).toBeLessThan(20_000);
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

  it("starts the parser in / without .env files, under the kernel's limits, with its budget as its only environment", async () => {
    const { spawned } = await watchingSpawn(() =>
      parseIsolated({ bytes: small }),
    );
    expect(spawned).toHaveLength(1);
    const [shell, flag, script, bun, ...rest] = spawned[0]!.cmd;
    expect([shell, flag, bun, rest.slice(0, 2)]).toEqual([
      "/bin/sh",
      "-c",
      process.execPath,
      ["--smol", "--no-env-file"],
    ]);
    for (const part of [
      "fit -t 10",
      "fit -t 12",
      "fit -d 3145728",
      "ulimit -S -c 0 && ulimit -H -c 0 || exit 97",
      'exec "$0" "$@"',
    ]) {
      expect(script).toContain(part);
    }
    expect(spawned[0]!.cwd).toBe("/");
    expect(Object.keys(spawned[0]!.env ?? {}).sort()).toEqual([
      "BUN_JSC_forceRAMSize",
      "PARSER_RSS_BYTES",
      "PARSER_TIMEOUT_MS",
      "PATH",
    ]);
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

  it("never loads a .env file of the directory it starts in", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hauswart-env-"));
    const probeDir = mkdtempSync(join(tmpdir(), "hauswart-probe-"));
    try {
      writeFileSync(join(dir, ".env"), "HAUSWART_CANARY=from-dot-env\n");
      const probe = join(probeDir, "probe.ts");
      writeFileSync(
        probe,
        "process.stdout.write(String(process.env.HAUSWART_CANARY));",
      );
      const run = async (cmd: string[]) => {
        const child = Bun.spawn(cmd, {
          cwd: dir,
          env: { PATH: process.env.PATH ?? "" },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [out] = await Promise.all([
          new Response(child.stdout).text(),
          child.exited,
        ]);
        return out;
      };
      // Without the flag Bun would read it: the canary is real.
      expect(await run([process.execPath, probe])).toBe("from-dot-env");
      expect(
        await run(parserCommand(probe, { dataKb: 3145728, cpuSeconds: 10 })),
      ).toBe("undefined");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(probeDir, { recursive: true, force: true });
    }
  });

  it.runIf(existsSync("/proc/self/limits"))(
    "takes the lower of what it wants and what the server inherited, and never dumps core",
    async () => {
      const probeDir = mkdtempSync(join(tmpdir(), "hauswart-probe-"));
      try {
        const probe = join(probeDir, "probe.ts");
        writeFileSync(
          probe,
          'process.stdout.write(require("node:fs").readFileSync("/proc/self/limits", "utf8"));',
        );
        const limitsOf = async (inherited: string) => {
          const child = Bun.spawn(
            [
              "/bin/sh",
              "-c",
              `${inherited}\nexec "$0" "$@"`,
              ...parserCommand(probe, { dataKb: 3145728, cpuSeconds: 10 }),
            ],
            { stdout: "pipe", stderr: "pipe" },
          );
          const [text, code] = await Promise.all([
            new Response(child.stdout).text(),
            child.exited,
          ]);
          expect(code).toBe(0);
          const line = (name: string) =>
            text
              .split("\n")
              .find((l) => l.startsWith(name))!
              .slice(26)
              .trim()
              .split(/\s+/)
              .slice(0, 2);
          return {
            cpu: line("Max cpu time"),
            data: line("Max data size"),
            core: line("Max core file size"),
          };
        };
        expect(await limitsOf("")).toEqual({
          cpu: ["10", "12"],
          data: ["3221225472", "3221225472"],
          core: ["0", "0"],
        });
        expect(
          await limitsOf(
            "ulimit -S -t 8; ulimit -H -t 8; ulimit -S -d 2097152; ulimit -H -d 2097152;",
          ),
        ).toEqual({
          cpu: ["8", "8"],
          data: ["2147483648", "2147483648"],
          core: ["0", "0"],
        });
      } finally {
        rmSync(probeDir, { recursive: true, force: true });
      }
    },
  );

  it("ends itself at its time and at its memory budget, with nobody else watching it", async () => {
    const child = (env: Record<string, string>, stdin: Uint8Array | "pipe") =>
      Bun.spawn([process.execPath, "--smol", CHILD], {
        env: { PATH: process.env.PATH ?? "", ...env },
        stdin,
        stdout: "pipe",
        stderr: "pipe",
      });
    // No input ever comes: only its own deadline ends it.
    const waiting = child(
      { PARSER_TIMEOUT_MS: "300", PARSER_RSS_BYTES: String(4 * 1024 ** 3) },
      "pipe",
    );
    await waiting.exited;
    expect(waiting.signalCode).toBe("SIGXCPU");
    const hungry = child(
      { PARSER_TIMEOUT_MS: "120000", PARSER_RSS_BYTES: String(96 * 1024 ** 2) },
      parserInput(slowWorkbook(), { bytes: slowWorkbook().length }),
    );
    await hungry.exited;
    expect(hungry.signalCode).toBe("SIGKILL");
  }, 60_000);

  it("allows one parse per person at a time: a second one is busy at once, another person's runs", async () => {
    const bytes = slowWorkbook();
    const first = outcome(
      parseIsolated({ bytes }, { owner: "a", timeoutMs: 200 }),
    );
    const second = await outcome(
      parseIsolated({ bytes: small }, { owner: "a" }),
    );
    expect(second.code).toBe("busy");
    // At once: long before the first one (killed at 200 ms) could have ended.
    expect(second.ms).toBeLessThan(1_000);
    const other = outcome(parseIsolated({ bytes: small }, { owner: "b" }));
    expect((await first).code).toBe("timeout");
    expect((await other).code).toBe("ok");
    expect(
      (await outcome(parseIsolated({ bytes: small }, { owner: "a" }))).code,
    ).toBe("ok");
  }, 60_000);

  it("holds its memory and time bounds when the server never looks again: the parser ends itself", async () => {
    for (const [limits, expected, signal] of [
      [
        { rssLimitBytes: 96 * 1024 * 1024, timeoutMs: 120_000 },
        { code: "too_large", details: { limit: "memory" } },
        "SIGKILL",
      ],
      [{ timeoutMs: 300 }, { code: "timeout" }, "SIGXCPU"],
    ] as const) {
      let stats: ParseStats | null = null;
      const result = await outcome(
        parseIsolated(
          { bytes: slowWorkbook() },
          {
            ...limits,
            // As if the server's event loop were blocked for good: no watchdog, no timer of the server runs.
            serverWatch: false,
            onStats: (s) => (stats = s),
          },
        ),
      );
      expect(result).toMatchObject(expected);
      // The server killed nothing: the parser's own watchdog did.
      expect(stats).toMatchObject({ killedBy: null, signal });
    }
  }, 120_000);

  it.runIf(existsSync("/proc/self/status"))(
    "holds them while the server's event loop is actually blocked",
    async () => {
      let endedWhileBlocked = false;
      let stats: ParseStats | null = null;
      // A file small enough to sit in the pipe whole: the parser reads it without the server's help.
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag"],
        ...Array.from({ length: 300 }, (_, i) => ["2024-01-02", `P${i}`, "1"]),
      ]);
      const result = await outcome(
        parseIsolated(
          { bytes },
          {
            timeoutMs: 10_000,
            onInputSent: (pid) => {
              // From here no timer, watchdog or read of the server runs until the parser is gone (or 60 s passed).
              endedWhileBlocked = blockUntil(() => !alive(pid), 60_000);
            },
            onStats: (s) => (stats = s),
          },
        ),
      );
      expect(bytes.length).toBeLessThan(16 * 1024);
      expect(endedWhileBlocked).toBe(true);
      // A parse this small is done long before its deadline; whatever ended it, it was not the server.
      expect(["ok", "timeout"]).toContain(result.code);
      expect(stats).toMatchObject({ killedBy: null });
    },
    120_000,
  );

  it("checks the parser's answer before using it", () => {
    const good = {
      ok: true,
      result: {
        format: "csv",
        sheets: [{ name: "csv", hidden: false, rows: 1 }],
        sheet: "csv",
        date1904: false,
        delimiter: ";",
        strings: ["Brot"],
        rows: [
          [0, [[0], 4.5, { d: 45000 }, { p: 0.5 }, { e: 1 }, null, true]],
          [1, [[0]], 1],
        ],
      },
    };
    expect(parserAnswerSchema.safeParse(good).success).toBe(true);
    for (const bad of [
      { ...good, extra: 1 },
      { ok: true, result: { ...good.result, rows: [[0, [{ x: 1 }]]] } },
      { ok: true, result: { ...good.result, rows: [[-1, []]] } },
      { ok: true, result: { ...good.result, format: "ods" } },
      { ok: false, code: "x".repeat(65) },
    ]) {
      expect(parserAnswerSchema.safeParse(bad).success).toBe(false);
    }
  });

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
