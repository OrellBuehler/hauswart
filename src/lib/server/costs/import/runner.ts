import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  COST_IMPORT_ERROR_CODES,
  COST_IMPORT_FORMATS,
  type CostImportErrorCode,
} from "#lib/api/enums.ts";
import { CostImportError } from "./errors";
import {
  decodeParsed,
  type ParsedFile,
  type ParseJob,
  type WireFile,
} from "./grid";
import { IMPORT_LIMITS } from "./limits";

/**
 * One parse at a time (each may take up to `parserRssBytes`), at most `MAX_QUEUED_JOBS` waiting; beyond that callers get
 * `busy` (503).
 */
export const MAX_QUEUED_JOBS = 4;

/** How often the parser's resident memory is read. */
const WATCH_MS = 25;

/**
 * Source checkout and tests run the TypeScript entry next to this file; the production build ships a bundled copy
 * (`bun run build` writes build/server/cost-import.parser.js).
 */
const PARSER_CANDIDATES = [
  "./parser.child.ts",
  "../cost-import.parser.js",
  "./cost-import.parser.js",
];

let parserPath: string | null | undefined;

function locateParser(): string | null {
  if (parserPath !== undefined) return parserPath;
  parserPath =
    PARSER_CANDIDATES.map((path) =>
      fileURLToPath(new URL(path, import.meta.url)),
    ).find((path) => existsSync(path)) ?? null;
  if (!parserPath) {
    console.error(
      JSON.stringify({
        event: "costs.import_parser_missing",
        candidates: PARSER_CANDIDATES,
      }),
    );
  }
  return parserPath;
}

/** Linux exposes a process's memory in /proc; elsewhere (macOS development machines) only the timeout applies. */
const procAvailable = existsSync("/proc/self/status");

const kbOf = (status: string, field: string): number => {
  const at = status.indexOf(`${field}:`);
  return at < 0
    ? 0
    : Number.parseInt(status.slice(at + field.length + 1).trimStart(), 10) || 0;
};

/** The memory a process holds in KiB, resident and swapped out together, or null once it is gone. */
function residentKb(pid: number): number | null {
  let status: string;
  try {
    status = readFileSync(`/proc/${pid}/status`, "utf8");
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ESRCH") return null;
    throw err;
  }
  if (!status.includes("VmRSS:")) return null;
  return kbOf(status, "VmRSS") + kbOf(status, "VmSwap");
}

/** The parser's exit when the shell could not set its limits, and when its input ended early (`parser.child.ts`). */
const LIMITS_FAILED = 97;
const INPUT_CUT = 3;

/**
 * The command that starts the parser: a shell sets limits the kernel enforces, then `exec`s Bun. The data segment (`-d`,
 * which counts JavaScriptCore's heap), the CPU time (`-t`: SIGXCPU at the soft limit, SIGKILL two seconds later) and core
 * dumps (`-c 0`: an abort at the data limit would otherwise write the upload to disk where the server runs with an
 * unlimited core size, as Docker's default is). Each limit is what is wanted or the hard limit the server inherited,
 * whichever is lower, so a server started under tighter limits still imports; only a shell that cannot set even those
 * exits with `LIMITS_FAILED`. They hold while the server's event loop is blocked and after the server is gone; the
 * parser's own watchdog and this module's are the faster layers on top. `ulimit -v` cannot be used: Bun reserves far more
 * address space than it touches. `--no-env-file` (and the working directory `/`, see `runParser`) keeps Bun from loading
 * a `.env` or `bunfig.toml` from where the server runs: the parser sees `PATH` and its budget and nothing else.
 */
export function parserCommand(
  script: string,
  limits: { dataKb: number; cpuSeconds: number },
): string[] {
  const { dataKb, cpuSeconds } = limits;
  const shell = [
    'fit() { h=$(ulimit -H "$1") || return 1; if [ "$h" = unlimited ] || [ "$h" -gt "$2" ]; then echo "$2"; else echo "$h"; fi; }',
    `t=$(fit -t ${cpuSeconds}) && T=$(fit -t ${cpuSeconds + 2}) && d=$(fit -d ${dataKb}) && ulimit -S -t "$t" && ulimit -H -t "$T" && ulimit -S -d "$d" && ulimit -H -d "$d" && ulimit -S -c 0 && ulimit -H -c 0 || exit ${LIMITS_FAILED}`,
    'exec "$0" "$@"',
  ].join("\n");
  return [
    "/bin/sh",
    "-c",
    shell,
    process.execPath,
    "--smol",
    "--no-env-file",
    script,
  ];
}

/** Signals a process dies of when an allocation fails under the data limit (or memory runs out in native code). */
const CRASH_SIGNALS = new Set([
  "SIGABRT",
  "SIGSEGV",
  "SIGBUS",
  "SIGTRAP",
  "SIGILL",
]);

const log = (event: string, fields: Record<string, unknown> = {}) =>
  console.error(JSON.stringify({ event, ...fields }));

let oomAdjustLogged = false;

/** Asks the kernel to kill the parser first when memory runs out (unprivileged processes may raise their score). */
function preferForOomKiller(pid: number): void {
  if (!procAvailable) return;
  try {
    writeFileSync(`/proc/${pid}/oom_score_adj`, "1000");
  } catch (err) {
    // The watchdog and the timeout still bound the parse; say once that this layer is missing.
    if (!oomAdjustLogged) {
      oomAdjustLogged = true;
      console.error(
        JSON.stringify({
          event: "costs.import_oom_score_unavailable",
          code: (err as { code?: unknown }).code ?? null,
        }),
      );
    }
  }
}

/** The parser's answer, checked like any other input before the server uses it. */
const wireCellSchema = z.union([
  z.null(),
  z.number(),
  z.boolean(),
  z.tuple([z.number().int().min(0)]),
  z.strictObject({ d: z.number() }),
  z.strictObject({ p: z.number() }),
  z.strictObject({ e: z.literal(1) }),
]);

const wireFileSchema = z.strictObject({
  format: z.enum(COST_IMPORT_FORMATS),
  sheets: z
    .array(
      z.strictObject({
        name: z.string().max(1024),
        hidden: z.boolean(),
        rows: z.number().int().min(0),
      }),
    )
    .max(IMPORT_LIMITS.sheets),
  sheet: z.string().max(1024),
  date1904: z.boolean(),
  delimiter: z.string().max(1).nullable(),
  strings: z.array(z.string()),
  rows: z
    .array(
      z.union([
        z.tuple([
          z.number().int().min(0),
          z.array(wireCellSchema).max(IMPORT_LIMITS.columns),
        ]),
        z.tuple([
          z.number().int().min(0),
          z.array(wireCellSchema).max(IMPORT_LIMITS.columns),
          z.literal(1),
        ]),
      ]),
    )
    .max(IMPORT_LIMITS.sheetRows),
}) satisfies z.ZodType<WireFile>;

export const parserAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), result: wireFileSchema }),
  z.strictObject({
    ok: z.literal(false),
    code: z.string().max(64),
    details: z.record(z.string(), z.unknown()).optional(),
    failure: z.string().optional(),
  }),
]);

const knownCode = (code: string): CostImportErrorCode =>
  (COST_IMPORT_ERROR_CODES as readonly string[]).includes(code)
    ? (code as CostImportErrorCode)
    : "unreadable";

/** An error's name as the parser reports it, if it is a plain name; anything else could carry text from the file. */
const errorName = (name: string) =>
  /^[A-Za-z]{1,64}$/.test(name) ? name : "Unknown";

export interface ParseStats {
  /** Wall-clock time of the parse, spawn included. */
  ms: number;
  /** The largest resident set seen by the watchdog (KiB); null where /proc is missing. */
  peakRssKb: number | null;
  /** The signal the parser died of, if one: `SIGXCPU` from its own watchdog or the kernel, `SIGKILL` from anyone. */
  signal: string | null;
  /** Whether this module killed it, and why; null when it ended any other way. */
  killedBy: "memory" | "timeout" | null;
}

export interface ParseOptions {
  timeoutMs?: number;
  rssLimitBytes?: number;
  /** The kernel's limit on the parser's data segment (`ulimit -d`) and CPU time (`ulimit -t`). */
  dataLimitBytes?: number;
  cpuLimitSeconds?: number;
  /** Who asked: one parse per person at a time, running or waiting; a second one is `busy` at once. */
  owner?: string;
  /** Told how long the parse took and how much memory it used, however it ended (tests measure refusals with it). */
  onStats?: (stats: ParseStats) => void;
  /** Told the parser's pid once its input is written. */
  onInputSent?: (pid: number) => void;
  /**
   * False switches this module's watchdog and timer off, as if the server's event loop never ran again while the parser
   * does: tests show with it that the parser bounds itself.
   */
  serverWatch?: boolean;
}

/** Runs the parser process for one file and turns how it ended into a result or a `CostImportError`. */
async function runParser(
  job: ParseJob,
  options: ParseOptions,
): Promise<{ file: ParsedFile; stats: ParseStats }> {
  const script = locateParser();
  if (!script) throw new CostImportError("busy");
  const started = performance.now();
  const timeoutMs = options.timeoutMs ?? IMPORT_LIMITS.timeoutMs;
  const rssLimitKb = Math.floor(
    (options.rssLimitBytes ?? IMPORT_LIMITS.parserRssBytes) / 1024,
  );
  const proc = Bun.spawn(
    parserCommand(script, {
      dataKb: Math.floor(
        (options.dataLimitBytes ?? IMPORT_LIMITS.parserDataBytes) / 1024,
      ),
      cpuSeconds: options.cpuLimitSeconds ?? IMPORT_LIMITS.parserCpuSeconds,
    }),
    {
      // Nowhere near the server's files: Bun would read a `.env` or `bunfig.toml` from its working directory.
      cwd: "/",
      stdin: "pipe",
      stdout: "pipe",
      // SheetJS's chatter and anything it would print from the file never reaches the server's log.
      stderr: "ignore",
      env: {
        PATH: process.env.PATH ?? "",
        // JavaScriptCore sizes its heap to the RAM it thinks it has: make it collect within the budget.
        BUN_JSC_forceRAMSize: String(rssLimitKb * 1024),
        // The parser's own watchdog thread (`parser.child.ts`).
        PARSER_RSS_BYTES: String(rssLimitKb * 1024),
        PARSER_TIMEOUT_MS: String(timeoutMs),
      },
    },
  );
  preferForOomKiller(proc.pid);
  let killedFor: "memory" | "timeout" | null = null;
  const kill = (reason: "memory" | "timeout") => {
    if (killedFor !== null) return;
    killedFor = reason;
    proc.kill("SIGKILL");
  };
  let peakRssKb: number | null = null;
  const stats = (): ParseStats => ({
    ms: performance.now() - started,
    peakRssKb,
    signal: typeof proc.signalCode === "string" ? proc.signalCode : null,
    killedBy: killedFor,
  });
  const serverWatch = options.serverWatch ?? true;
  const watch =
    procAvailable && serverWatch
      ? setInterval(() => {
          const rss = residentKb(proc.pid);
          if (rss === null) return;
          peakRssKb = Math.max(peakRssKb ?? 0, rss);
          if (rss > rssLimitKb) kill("memory");
        }, WATCH_MS)
      : null;
  const timer = serverWatch
    ? setTimeout(() => kill("timeout"), timeoutMs)
    : undefined;
  try {
    const header = new TextEncoder().encode(
      JSON.stringify({
        ...(job.sheet === undefined ? {} : { sheet: job.sheet }),
        bytes: job.bytes.length,
      }),
    );
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, header.length, true);
    // A parser that died early (killed, or crashed) closes its end: its exit says what happened, not the write.
    let writeFailed = false;
    try {
      proc.stdin.write(length);
      proc.stdin.write(header);
      proc.stdin.write(job.bytes);
      await proc.stdin.end();
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      writeFailed = true;
    }
    options.onInputSent?.(proc.pid);

    const chunks: Uint8Array[] = [];
    let received = 0;
    const reader = proc.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > IMPORT_LIMITS.outputBytes) {
        kill("memory");
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    const exitCode = await proc.exited;
    if (killedFor === "memory") {
      throw new CostImportError("too_large", { limit: "memory" });
    }
    if (killedFor === "timeout") throw new CostImportError("timeout");
    const signal = proc.signalCode;
    if (signal === "SIGXCPU") throw new CostImportError("timeout");
    // Killed from outside (the kernel's OOM killer) or crashed in an allocation the data limit refused.
    if (signal === "SIGKILL") {
      throw new CostImportError("too_large", { limit: "memory" });
    }
    if (typeof signal === "string" && CRASH_SIGNALS.has(signal)) {
      log("costs.import_parser_crashed", { signal });
      throw new CostImportError("too_large", { limit: "memory" });
    }
    if (exitCode === LIMITS_FAILED) {
      log("costs.import_parser_limits_failed");
      throw new CostImportError("busy");
    }
    if (exitCode !== 0 || writeFailed) {
      log(
        exitCode === INPUT_CUT || writeFailed
          ? "costs.import_parser_input_lost"
          : "costs.import_parser_failed",
        { exitCode, signal },
      );
      throw new CostImportError("unreadable");
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      log("costs.import_parser_garbled");
      throw new CostImportError("unreadable");
    }
    const answer = parserAnswerSchema.safeParse(raw);
    if (!answer.success) {
      log("costs.import_parser_garbled");
      throw new CostImportError("unreadable");
    }
    const message = answer.data;
    if (!message.ok) {
      if (message.failure !== undefined) {
        log("costs.import_parse_failed", { name: errorName(message.failure) });
      }
      throw new CostImportError(knownCode(message.code), message.details);
    }
    return { file: decodeParsed(message.result), stats: stats() };
  } finally {
    clearTimeout(timer);
    if (watch) clearInterval(watch);
    options.onStats?.(stats());
    if (proc.exitCode === null && proc.signalCode === null)
      proc.kill("SIGKILL");
  }
}

interface Pending {
  job: ParseJob;
  options: ParseOptions;
  resolve: (result: { file: ParsedFile; stats: ParseStats }) => void;
  reject: (error: unknown) => void;
}

const queue: Pending[] = [];
let running = false;
/** Whose parse runs or waits: one each. */
const owners = new Set<string>();

function pump(): void {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  running = true;
  runParser(next.job, next.options)
    .then(next.resolve, next.reject)
    .finally(() => {
      running = false;
      pump();
    });
}

/**
 * Reads an uploaded spreadsheet in a parser process of its own. Rejects with `CostImportError`: the parser's refusal,
 * `timeout` when it ran longer than `timeoutMs`, `too_large` (`details.limit` `memory`) when its resident memory went
 * past `rssLimitBytes` or its answer past `outputBytes` (it is killed either way, so nothing stays allocated), `busy`
 * when too many files are waiting or the parser script is missing.
 */
export function parseIsolated(
  job: ParseJob,
  options: ParseOptions = {},
): Promise<{ file: ParsedFile; stats: ParseStats }> {
  return new Promise((resolve, reject) => {
    const owner = options.owner;
    if (
      queue.length >= MAX_QUEUED_JOBS ||
      (owner !== undefined && owners.has(owner))
    ) {
      reject(new CostImportError("busy"));
      return;
    }
    if (owner !== undefined) owners.add(owner);
    const release = () => {
      if (owner !== undefined) owners.delete(owner);
    };
    queue.push({
      job,
      options,
      resolve: (result) => {
        release();
        resolve(result);
      },
      reject: (error) => {
        release();
        reject(error);
      },
    });
    pump();
  });
}
