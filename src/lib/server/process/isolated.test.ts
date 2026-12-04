import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createIsolatedRunner,
  isolatedCommand,
  IsolatedError,
  type IsolatedLimits,
  type IsolatedStats,
} from "./isolated";
import { frameParts } from "./protocol";

const CHILD = join(import.meta.dirname, "isolated-child.ts");

/** Small limits, so that a child that misbehaves is ended within a second or two. */
const LIMITS: IsolatedLimits = {
  timeoutMs: 1500,
  rssBytes: 200 * 1024 * 1024,
  dataBytes: 3 * 1024 * 1024 * 1024,
  cpuSeconds: 10,
  outputBytes: 1024 * 1024,
};

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);

describe("the process runner", () => {
  let dir: string;
  const runners: ReturnType<typeof createIsolatedRunner>[] = [];

  /**
   * A script for the child: what it does with the job is the `body` of `async (header, body) => ...`. It watches its own
   * budget (`startWatchdog`) unless `watchdog` is false: the tests of the server's watchdog and timer need a child that does
   * not race them.
   */
  async function script(
    name: string,
    run: string,
    options: { watchdog?: boolean } = {},
  ): Promise<string> {
    const file = join(dir, `${name}.ts`);
    await writeFile(
      file,
      `import { readJob, startWatchdog, writeAnswer } from ${JSON.stringify(CHILD)};
${options.watchdog === false ? "" : "startWatchdog();"}
const { header, body } = await readJob();
const run = async (header: any, body: Uint8Array) => { ${run} };
await run(header, body);
process.exit(0);
`,
    );
    return file;
  }
  function runnerFor(
    file: string,
    over: Partial<{
      limits: Partial<IsolatedLimits>;
      maxConcurrent: number;
      maxQueued: number;
    }> = {},
  ) {
    const runner = createIsolatedRunner({
      name: "test",
      base: pathToFileURL(`${dir}/`).href,
      candidates: [`./${file.split("/").pop()}`],
      limits: { ...LIMITS, ...over.limits },
      maxConcurrent: over.maxConcurrent ?? 2,
      maxQueued: over.maxQueued ?? 4,
    });
    runners.push(runner);
    return runner;
  }
  async function failure(promise: Promise<unknown>): Promise<IsolatedError> {
    try {
      await promise;
    } catch (err) {
      if (err instanceof IsolatedError) return err;
      throw err;
    }
    throw new Error("expected the job to fail");
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "hauswart-test-isolated-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());

  it("runs a job in a process of its own and answers with a frame", async () => {
    const runner = runnerFor(
      await script(
        "echo",
        `await writeAnswer({ pid: process.pid, header }, new TextEncoder().encode(new TextDecoder().decode(body).toUpperCase()));`,
      ),
    );
    let stats: IsolatedStats | undefined;
    const answer = await runner.run({ n: 1 }, bytes("hello"), {
      onStats: (s) => (stats = s),
    });
    expect(text(answer.body)).toBe("HELLO");
    const header = answer.header as { pid: number; header: unknown };
    expect(header.header).toEqual({ n: 1 });
    expect(header.pid).not.toBe(process.pid);
    expect(header.pid).toBe(stats!.pid);
    expect(stats).toMatchObject({ killedBy: null, signal: null });
  });

  it("starts the child with nothing of the server's environment, in the root directory, under the kernel's limits", async () => {
    process.env.HAUSWART_SECRET_KEY_CANARY = "canary-value";
    try {
      const runner = runnerFor(
        await script(
          "env",
          // A header is at most 4 KB, and PATH alone can be that long under `bun run`: send names, not values.
          `const { readFileSync } = await import("node:fs");
const limits = readFileSync("/proc/self/limits", "utf8")
  .split("\\n")
  .filter((line) => /^Max (core file size|cpu time|data size)/.test(line))
  .join("\\n");
await writeAnswer({
  names: Object.keys(process.env),
  leaked: JSON.stringify(process.env).includes("canary"),
  cwd: process.cwd(),
  limits,
});`,
        ),
      );
      const answer = await runner.run({}, new Uint8Array(0));
      const { names, leaked, cwd, limits } = answer.header as {
        names: string[];
        leaked: boolean;
        cwd: string;
        limits: string;
      };
      expect(leaked).toBe(false);
      expect(
        names.filter((k) => !/^(PATH|PWD|SHLVL|_|OLDPWD)$/.test(k)).sort(),
      ).toEqual([
        "BUN_JSC_forceRAMSize",
        "ISOLATED_RSS_BYTES",
        "ISOLATED_TIMEOUT_MS",
      ]);
      expect(cwd).toBe("/");
      const limit = (name: string) =>
        limits
          .split("\n")
          .find((line) => line.startsWith(name))
          ?.split(/\s{2,}/);
      expect(limit("Max core file size")?.slice(1, 3)).toEqual(["0", "0"]);
      expect(limit("Max cpu time")?.[1]).toBe("10");
      expect(limit("Max data size")?.[1]).toBe(String(3 * 1024 * 1024 * 1024));
    } finally {
      delete process.env.HAUSWART_SECRET_KEY_CANARY;
    }
  });

  it("sets each limit to the hard limit the server inherited when that is lower", () => {
    const [shell, flag, command] = isolatedCommand("/x.ts", {
      dataKb: 1000,
      cpuSeconds: 5,
    });
    expect([shell, flag]).toEqual(["/bin/sh", "-c"]);
    expect(command).toContain("ulimit -H -t");
    expect(command).toContain("exit 97");
  });

  describe("a child that does not behave", () => {
    it("is stopped at its time, and the server's event loop never notices", async () => {
      const runner = runnerFor(
        await script("spin", `for (;;) {}`, { watchdog: false }),
      );
      let gap = 0;
      let last = performance.now();
      const ticker = setInterval(() => {
        const now = performance.now();
        gap = Math.max(gap, now - last - 10);
        last = now;
      }, 10);
      let stats: IsolatedStats | undefined;
      const started = Date.now();
      try {
        const err = await failure(
          runner.run({}, new Uint8Array(0), {
            limits: { timeoutMs: 400 },
            onStats: (s) => (stats = s),
          }),
        );
        expect(err.failure).toBe("timeout");
      } finally {
        clearInterval(ticker);
      }
      expect(Date.now() - started).toBeLessThan(4000);
      expect(stats!.killedBy).not.toBeNull();
      expect(gap).toBeLessThan(1000);
    });

    it("ends itself at its time when the server's watchdog is off", async () => {
      const runner = runnerFor(await script("spin-alone", `for (;;) {}`));
      let stats: IsolatedStats | undefined;
      const err = await failure(
        runner.run({}, new Uint8Array(0), {
          limits: { timeoutMs: 400 },
          serverWatch: false,
          onStats: (s) => (stats = s),
        }),
      );
      expect(err.failure).toBe("timeout");
      expect(stats).toMatchObject({ killedBy: null, signal: "SIGXCPU" });
    });

    const hog = `const keep: Uint8Array[] = []; for (;;) { keep.push(new Uint8Array(8 * 1024 * 1024).fill(1)); await Bun.sleep(1); }`;

    it("is stopped at its memory", async () => {
      const runner = runnerFor(await script("hog", hog, { watchdog: false }));
      let stats: IsolatedStats | undefined;
      const started = Date.now();
      const err = await failure(
        runner.run({}, new Uint8Array(0), { onStats: (s) => (stats = s) }),
      );
      expect(err.failure).toBe("memory");
      expect(stats!.killedBy).toBe("memory");
      expect(Date.now() - started).toBeLessThan(4000);
      expect(stats!.peakRssKb! / 1024).toBeLessThan(600);
    });

    it("ends itself at its memory when the server's watchdog is off", async () => {
      const runner = runnerFor(await script("hog-alone", hog));
      let stats: IsolatedStats | undefined;
      const err = await failure(
        runner.run({}, new Uint8Array(0), {
          serverWatch: false,
          onStats: (s) => (stats = s),
        }),
      );
      expect(err.failure).toBe("memory");
      expect(stats).toMatchObject({ killedBy: null, signal: "SIGKILL" });
    });

    it("does not leave the process behind", async () => {
      const runner = runnerFor(await script("spin-gone", `for (;;) {}`));
      let pid = 0;
      await failure(
        runner.run({}, new Uint8Array(0), {
          limits: { timeoutMs: 300 },
          onStats: (s) => (pid = s.pid),
        }),
      );
      await vi.waitFor(() => {
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
      });
    });

    it("an answer past the output cap is stopped and counted as memory", async () => {
      const runner = runnerFor(
        await script(
          "loud",
          `await writeAnswer({}, new Uint8Array(4 * 1024 * 1024).fill(7));`,
        ),
      );
      expect((await failure(runner.run({}, new Uint8Array(0)))).failure).toBe(
        "memory",
      );
    });

    it("a crash in native code is counted as memory and logged by its signal", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const runner = runnerFor(await script("abort", `process.abort();`));
      expect((await failure(runner.run({}, new Uint8Array(0)))).failure).toBe(
        "memory",
      );
      expect(error.mock.calls.map((c) => JSON.parse(String(c[0])))).toEqual([
        { event: "test.child_crashed", signal: "SIGABRT" },
      ]);
    });

    it("a child that exits with an error, or answers with something that is not a frame, has failed", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const exits = runnerFor(await script("exit1", `process.exit(1);`));
      expect((await failure(exits.run({}, new Uint8Array(0)))).failure).toBe(
        "failed",
      );
      const garbles = runnerFor(
        await script("garble", `await Bun.write(Bun.stdout, "not a frame");`),
      );
      expect((await failure(garbles.run({}, new Uint8Array(0)))).failure).toBe(
        "failed",
      );
      expect(
        error.mock.calls.map((c) => JSON.parse(String(c[0])).event),
      ).toEqual(["test.child_failed", "test.child_garbled"]);
    });

    it("what the child prints never reaches the answer or the server's log", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const runner = runnerFor(
        await script(
          "chatty",
          `console.log("secret on stdout"); console.warn("secret on stderr"); await writeAnswer({ ok: true });`,
        ),
      );
      expect((await runner.run({}, new Uint8Array(0))).header).toEqual({
        ok: true,
      });
      expect(error).not.toHaveBeenCalled();
    });
  });

  describe("the child's input", () => {
    it("a child whose input ends before the frame does exits without answering", async () => {
      const file = await script("never", `await writeAnswer({ ran: true });`);
      const [lengths, header] = frameParts({}, new Uint8Array(10));
      const proc = Bun.spawn([process.execPath, "--no-env-file", file], {
        cwd: "/",
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      });
      proc.stdin.write(lengths);
      proc.stdin.write(header);
      proc.stdin.write(new Uint8Array([1, 2, 3]));
      await proc.stdin.end();
      expect(await proc.exited).toBe(3);
      expect(await new Response(proc.stdout).text()).toBe("");
    });
  });

  describe("places", () => {
    it("is busy when the script does not exist, and says so once in the log", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const runner = runnerFor(join(dir, "missing.ts"));
      expect((await failure(runner.run({}, new Uint8Array(0)))).failure).toBe(
        "busy",
      );
      expect((await failure(runner.run({}, new Uint8Array(0)))).failure).toBe(
        "busy",
      );
      expect(
        error.mock.calls.map((c) => JSON.parse(String(c[0])).event),
      ).toEqual(["test.child_missing"]);
    });

    it("runs `maxConcurrent` jobs at once, keeps `maxQueued` waiting and refuses the rest at once", async () => {
      const runner = runnerFor(
        await script(
          "slow",
          `await Bun.sleep(300); await writeAnswer({ pid: process.pid });`,
        ),
        { maxConcurrent: 2, maxQueued: 3 },
      );
      const jobs = Array.from({ length: 7 }, () =>
        runner.run({}, new Uint8Array(0)).then(
          (answer) => ({ ok: true as const, answer }),
          (err: unknown) => ({ ok: false as const, err }),
        ),
      );
      const results = await Promise.all(jobs);
      const done = results.filter((r) => r.ok);
      const refused = results.filter((r) => !r.ok);
      expect(done).toHaveLength(5);
      expect(refused).toHaveLength(2);
      for (const r of refused) {
        expect((r as { err: IsolatedError }).err.failure).toBe("busy");
      }
      expect(
        new Set(
          done.map(
            (r) =>
              (r as { answer: { header: { pid: number } } }).answer.header.pid,
          ),
        ).size,
      ).toBe(5);
    });

    it("one job after another keeps working after a job was killed", async () => {
      const runner = runnerFor(
        await script(
          "mixed",
          `if (header.spin) for (;;) {} await writeAnswer({ ok: true });`,
        ),
        { maxConcurrent: 1 },
      );
      await failure(
        runner.run({ spin: true }, new Uint8Array(0), {
          limits: { timeoutMs: 300 },
        }),
      );
      expect((await runner.run({}, new Uint8Array(0))).header).toEqual({
        ok: true,
      });
    });
  });
});
