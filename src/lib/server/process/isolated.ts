import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeFrame, frameParts, LIMITS_FAILED } from "./protocol";

/**
 * Runs one job in a process of its own, under limits that need nothing of the server: for reading a file that somebody else
 * made with a library that has no bounds of its own (a PDF), where a hostile file could otherwise block the event loop or
 * take all memory of the server. A fresh process per job (`process.execPath --smol --no-env-file <script>`, working directory
 * `/`, an environment of `PATH` and its budget only), the job on stdin and the answer on stdout, both frames (`protocol.ts`).
 * **Three bounds**, the hard ones needing nothing of the server:
 *
 * 1. the kernel's: a shell sets them and `exec`s Bun (`isolatedCommand`): CPU time (SIGXCPU at the soft limit, SIGKILL two
 *    seconds later), data segment, core dumps off;
 * 2. the child's own watchdog thread (`startWatchdog` in `isolated-child.ts`): its resident memory and its time;
 * 3. the server's watchdog and timer here: `/proc/<pid>/status` `VmRSS + VmSwap` every 25 ms and one timer, both `SIGKILL`
 *    (where `/proc` does not exist, only the timer).
 *
 * How the child ended decides the failure: `timeout` (our timer, or SIGXCPU), `memory` (our watchdog, SIGKILL from anyone
 * else, a crash in an allocation the data limit refused, more output than the cap), `failed` (any other exit or an answer
 * that is not a frame), `busy` (the queue is full, the script is missing or the shell could not set the limits).
 */

export interface IsolatedLimits {
  /** Wall-clock time of one job, the child's own watchdog and this module's timer. */
  timeoutMs: number;
  /** Resident memory (Linux; swap counts) beyond which the child is killed. */
  rssBytes: number;
  /** The kernel's limit on its data segment (`ulimit -d`): the last resort, set well above `rssBytes`. */
  dataBytes: number;
  /** The kernel's limit on its CPU time (`ulimit -t`): the last resort, set above `timeoutMs`. */
  cpuSeconds: number;
  /** The most it may write to stdout. */
  outputBytes: number;
}

export type IsolatedFailure = "timeout" | "memory" | "failed" | "busy";

export class IsolatedError extends Error {
  override name = "IsolatedError";
  constructor(readonly failure: IsolatedFailure) {
    super(`The job did not finish: ${failure}.`);
  }
}

export interface IsolatedStats {
  /** Wall-clock time of the job, spawn included. */
  ms: number;
  /** The largest resident set the watchdog saw (KiB); null where /proc is missing. */
  peakRssKb: number | null;
  /** The signal the child died of, if one. */
  signal: string | null;
  /** Whether this module killed it, and why; null when it ended any other way. */
  killedBy: "memory" | "timeout" | null;
  pid: number;
}

export interface IsolatedRunOptions {
  /** Limits to use for this job instead of the runner's (tests make them small). */
  limits?: Partial<IsolatedLimits>;
  /** Told how the job went however it ended. */
  onStats?: (stats: IsolatedStats) => void;
  /**
   * False switches this module's watchdog and timer off, as if the server's event loop never ran again while the child does:
   * tests show with it that the child bounds itself.
   */
  serverWatch?: boolean;
}

export interface IsolatedRunnerConfig {
  /** Names the log lines (`<name>.child_failed`, ...). */
  name: string;
  /** The module the candidates are relative to: its `import.meta.url`. */
  base: string;
  /**
   * Where the script of the child may be, relative to `base`, in order: the TypeScript source next to the module (checkout and
   * tests), the bundled script of the production build (`build/server/<name>.js`, one level up from a chunk or next to it).
   */
  candidates: string[];
  limits: IsolatedLimits;
  /** Jobs that run at once; more wait. */
  maxConcurrent: number;
  /** Jobs that wait for a free place; beyond this a job is `busy` at once. */
  maxQueued: number;
}

export interface IsolatedRunner {
  /** Runs one job; resolves with the child's answer frame or rejects with an `IsolatedError`. */
  run(
    header: unknown,
    body: Uint8Array,
    options?: IsolatedRunOptions,
  ): Promise<{ header: unknown; body: Uint8Array }>;
}

/** How often the child's resident memory is read. */
const WATCH_MS = 25;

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

/**
 * The command that starts the child: a shell sets limits the kernel enforces, then `exec`s Bun. The data segment (`-d`,
 * which counts JavaScriptCore's heap), the CPU time (`-t`: SIGXCPU at the soft limit, SIGKILL two seconds later) and core
 * dumps (`-c 0`: an abort at the data limit would otherwise write the job's data to disk where the server runs with an
 * unlimited core size, as Docker's default is). Each limit is what is wanted or the hard limit the server inherited,
 * whichever is lower, so a server started under tighter limits still works; only a shell that cannot set even those exits
 * with `LIMITS_FAILED`. They hold while the server's event loop is blocked and after the server is gone; the child's own
 * watchdog and this module's are the faster layers on top. `ulimit -v` cannot be used: Bun reserves far more address space
 * than it touches. `--no-env-file` (and the working directory `/`, see `runOnce`) keeps Bun from loading a `.env` or
 * `bunfig.toml` from where the server runs: the child sees `PATH` and its budget and nothing else. The shell is POSIX
 * (dash, bash and busybox ash all run it).
 */
export function isolatedCommand(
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

export function createIsolatedRunner(
  config: IsolatedRunnerConfig,
): IsolatedRunner {
  const log = (event: string, fields: Record<string, unknown> = {}) =>
    console.error(
      JSON.stringify({ event: `${config.name}.${event}`, ...fields }),
    );

  let scriptPath: string | null | undefined;
  function locateScript(): string | null {
    if (scriptPath !== undefined) return scriptPath;
    scriptPath =
      config.candidates
        .map((path) => fileURLToPath(new URL(path, config.base)))
        .find((path) => existsSync(path)) ?? null;
    if (!scriptPath) log("child_missing", { candidates: config.candidates });
    return scriptPath;
  }

  let oomAdjustLogged = false;
  /** Asks the kernel to kill the child first when memory runs out (unprivileged processes may raise their score). */
  function preferForOomKiller(pid: number): void {
    if (!procAvailable) return;
    try {
      writeFileSync(`/proc/${pid}/oom_score_adj`, "1000");
    } catch (err) {
      // The watchdogs and the timeout still bound the job; say once that this layer is missing.
      if (!oomAdjustLogged) {
        oomAdjustLogged = true;
        log("oom_score_unavailable", {
          code: (err as { code?: unknown }).code ?? null,
        });
      }
    }
  }

  async function runOnce(
    header: unknown,
    body: Uint8Array,
    options: IsolatedRunOptions,
  ): Promise<{ header: unknown; body: Uint8Array }> {
    const script = locateScript();
    if (!script) throw new IsolatedError("busy");
    const limits = { ...config.limits, ...options.limits };
    const started = performance.now();
    const rssLimitKb = Math.floor(limits.rssBytes / 1024);
    const proc = Bun.spawn(
      isolatedCommand(script, {
        dataKb: Math.floor(limits.dataBytes / 1024),
        cpuSeconds: limits.cpuSeconds,
      }),
      {
        // Nowhere near the server's files: Bun would read a `.env` or `bunfig.toml` from its working directory.
        cwd: "/",
        stdin: "pipe",
        stdout: "pipe",
        // What a library prints about a hostile file never reaches the server's log.
        stderr: "ignore",
        env: {
          PATH: process.env.PATH ?? "",
          // JavaScriptCore sizes its heap to the RAM it thinks it has: make it collect within the budget.
          BUN_JSC_forceRAMSize: String(rssLimitKb * 1024),
          // The child's own watchdog thread (`isolated-child.ts`).
          ISOLATED_RSS_BYTES: String(rssLimitKb * 1024),
          ISOLATED_TIMEOUT_MS: String(limits.timeoutMs),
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
    const stats = (): IsolatedStats => ({
      ms: performance.now() - started,
      peakRssKb,
      signal: typeof proc.signalCode === "string" ? proc.signalCode : null,
      killedBy: killedFor,
      pid: proc.pid,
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
      ? setTimeout(() => kill("timeout"), limits.timeoutMs)
      : undefined;
    try {
      // A child that died early (killed, or crashed) closes its end: its exit says what happened, not the write.
      let writeFailed = false;
      try {
        for (const part of frameParts(header, body)) proc.stdin.write(part);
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
        if (received > limits.outputBytes) {
          kill("memory");
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
      const exitCode = await proc.exited;
      if (killedFor === "memory") throw new IsolatedError("memory");
      if (killedFor === "timeout") throw new IsolatedError("timeout");
      const signal = proc.signalCode;
      if (signal === "SIGXCPU") throw new IsolatedError("timeout");
      // Killed from outside (the child's own watchdog, the kernel's OOM killer) or crashed in an allocation the data limit refused.
      if (signal === "SIGKILL") throw new IsolatedError("memory");
      if (typeof signal === "string" && CRASH_SIGNALS.has(signal)) {
        log("child_crashed", { signal });
        throw new IsolatedError("memory");
      }
      if (exitCode === LIMITS_FAILED) {
        log("limits_failed");
        throw new IsolatedError("busy");
      }
      if (exitCode !== 0 || writeFailed) {
        log("child_failed", { exitCode, signal });
        throw new IsolatedError("failed");
      }
      const answer = decodeFrame(Buffer.concat(chunks));
      if (!answer) {
        log("child_garbled");
        throw new IsolatedError("failed");
      }
      return answer;
    } finally {
      clearTimeout(timer);
      if (watch) clearInterval(watch);
      options.onStats?.(stats());
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGKILL");
      }
    }
  }

  interface Pending {
    header: unknown;
    body: Uint8Array;
    options: IsolatedRunOptions;
    resolve: (answer: { header: unknown; body: Uint8Array }) => void;
    reject: (error: unknown) => void;
  }
  const queue: Pending[] = [];
  let running = 0;

  function pump(): void {
    while (running < config.maxConcurrent) {
      const next = queue.shift();
      if (!next) return;
      running += 1;
      runOnce(next.header, next.body, next.options)
        .then(next.resolve, next.reject)
        .finally(() => {
          running -= 1;
          pump();
        });
    }
  }

  return {
    run(header, body, options = {}) {
      return new Promise((resolve, reject) => {
        if (queue.length >= config.maxQueued) {
          reject(new IsolatedError("busy"));
          return;
        }
        queue.push({ header, body, options, resolve, reject });
        pump();
      });
    },
  };
}
