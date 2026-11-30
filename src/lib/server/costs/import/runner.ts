import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  COST_IMPORT_ERROR_CODES,
  type CostImportErrorCode,
} from "#lib/api/enums.ts";
import { CostImportError } from "./errors";
import {
  decodeParsed,
  type ParsedFile,
  type ParseJob,
  type ParseJobResult,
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

/** The resident set of a process in KiB, or null once it is gone. */
function residentKb(pid: number): number | null {
  let status: string;
  try {
    status = readFileSync(`/proc/${pid}/status`, "utf8");
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ESRCH") return null;
    throw err;
  }
  const at = status.indexOf("VmRSS:");
  if (at < 0) return null;
  return Number.parseInt(status.slice(at + 6).trimStart(), 10);
}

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

const knownCode = (code: string): CostImportErrorCode =>
  (COST_IMPORT_ERROR_CODES as readonly string[]).includes(code)
    ? (code as CostImportErrorCode)
    : "unreadable";

export interface ParseStats {
  /** Wall-clock time of the parse, spawn included. */
  ms: number;
  /** The largest resident set seen by the watchdog (KiB); null where /proc is missing. */
  peakRssKb: number | null;
}

export interface ParseOptions {
  timeoutMs?: number;
  rssLimitBytes?: number;
  /** Told how long the parse took and how much memory it used, however it ended (tests measure refusals with it). */
  onStats?: (stats: ParseStats) => void;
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
  const proc = Bun.spawn([process.execPath, "--smol", script], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: {
      PATH: process.env.PATH ?? "",
      // JavaScriptCore sizes its heap to the RAM it thinks it has: make it collect within the budget.
      BUN_JSC_forceRAMSize: String(rssLimitKb * 1024),
    },
  });
  preferForOomKiller(proc.pid);
  let killedFor: "memory" | "timeout" | null = null;
  const kill = (reason: "memory" | "timeout") => {
    if (killedFor !== null) return;
    killedFor = reason;
    proc.kill("SIGKILL");
  };
  let peakRssKb: number | null = null;
  const watch = procAvailable
    ? setInterval(() => {
        const rss = residentKb(proc.pid);
        if (rss === null) return;
        peakRssKb = Math.max(peakRssKb ?? 0, rss);
        if (rss > rssLimitKb) kill("memory");
      }, WATCH_MS)
    : null;
  const timer = setTimeout(() => kill("timeout"), timeoutMs);
  try {
    const header = new TextEncoder().encode(
      JSON.stringify(job.sheet === undefined ? {} : { sheet: job.sheet }),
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
    if (exitCode !== 0) {
      // Killed from outside (the kernel's OOM killer) or crashed: it ran out of memory or could not read the file.
      if (proc.signalCode === "SIGKILL") {
        throw new CostImportError("too_large", { limit: "memory" });
      }
      console.error(
        JSON.stringify({ event: "costs.import_parser_failed", exitCode }),
      );
      throw new CostImportError("unreadable");
    }
    if (writeFailed) {
      console.error(
        JSON.stringify({ event: "costs.import_parser_input_lost" }),
      );
      throw new CostImportError("unreadable");
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    let message: ParseJobResult;
    try {
      message = JSON.parse(text) as ParseJobResult;
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      console.error(JSON.stringify({ event: "costs.import_parser_garbled" }));
      throw new CostImportError("unreadable");
    }
    if (!message.ok) {
      throw new CostImportError(knownCode(message.code), message.details);
    }
    return {
      file: decodeParsed(message.result),
      stats: { ms: performance.now() - started, peakRssKb },
    };
  } finally {
    clearTimeout(timer);
    if (watch) clearInterval(watch);
    options.onStats?.({ ms: performance.now() - started, peakRssKb });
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
    if (queue.length >= MAX_QUEUED_JOBS) {
      reject(new CostImportError("busy"));
      return;
    }
    queue.push({ job, options, resolve, reject });
    pump();
  });
}
