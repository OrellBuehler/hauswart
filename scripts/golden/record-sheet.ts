import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CostImportError } from "../../src/lib/server/costs/import/errors.ts";
import { parseIsolated } from "../../src/lib/server/costs/import/runner.ts";

/**
 * Writes down what the TypeScript parser answers for every file its unit tests build, for the Go reader
 * (`internal/sheet`): `bun scripts/golden/record-sheet.ts <out.json.gz> <test path>...`. The files are taken from the
 * calls the tests make and then read once each in the parser process, so an answer is what the server would have got.
 * The smallest files of every kind of answer and of every test are kept, up to the size of the output. `GOLDEN_ALL`
 * names a file that gets all of them, to check a change of the reader against.
 */
const BUDGET = 400 * 1024;

const [out, ...tests] = process.argv.slice(2);
if (!out || tests.length === 0) {
  throw new Error("usage: record-sheet.ts <out> <tests...>");
}

interface Input {
  bytes: string;
  sheet: string | null;
  test: string;
}

const inputs = new Map<string, Input>();
const dir = mkdtempSync(join(tmpdir(), "golden-sheet-"));
try {
  for (const test of tests) {
    const calls = mkdtempSync(join(dir, "calls-"));
    const run = spawnSync(
      "bun",
      [
        "--bun",
        "vitest",
        "run",
        "--config",
        "scripts/golden/vitest-sheet.config.ts",
        test,
      ],
      {
        stdio: ["ignore", "pipe", "inherit"],
        env: { ...process.env, GOLDEN_OUT: calls },
      },
    );
    process.stdout.write(
      run.stdout.toString().split("\n").slice(-6).join("\n"),
    );
    for (const name of readdirSync(calls)) {
      for (const line of readFileSync(join(calls, name), "utf8").split("\n")) {
        if (line === "") continue;
        const job = JSON.parse(line) as Omit<Input, "test">;
        inputs.set(`${job.sheet}\n${job.bytes}`, { ...job, test });
      }
    }
    rmSync(calls, { recursive: true, force: true });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

async function answer(input: Input): Promise<unknown> {
  try {
    const { file } = await parseIsolated({
      bytes: Buffer.from(input.bytes, "base64"),
      ...(input.sheet === null ? {} : { sheet: input.sheet }),
    });
    return file;
  } catch (err) {
    if (!(err instanceof CostImportError)) throw err;
    const details = Object.keys(err.details ?? {}).length
      ? err.details
      : undefined;
    return { error: err.code, details };
  }
}

interface Line {
  line: string;
  size: number;
  test: string;
  kind: string;
}

const lines: Line[] = [];
for (const input of inputs.values()) {
  const result = await answer(input);
  const line = JSON.stringify({
    fn: "parse",
    args: [{ $bytes: input.bytes }, input.sheet],
    out: result,
  });
  const { error, details, format } = result as {
    error?: string;
    details?: { limit?: string };
    format?: string;
  };
  const kind = `${error ?? format} ${details?.limit ?? ""}`;
  lines.push({ line, size: gzipSync(line).length, test: input.test, kind });
}
lines.sort((a, b) => a.size - b.size);

function write(path: string, kept: Iterable<Line>): number {
  const text = [...kept].map((l) => l.line).sort();
  writeFileSync(path, gzipSync(text.join("\n") + "\n", { level: 9 }));
  return text.length;
}

if (process.env.GOLDEN_ALL) write(process.env.GOLDEN_ALL, lines);

// One of every kind first, then every test file in turn gives its smallest one, so that none crowds out the others.
const queues = tests.map((test) => lines.filter((l) => l.test === test));
const kept = new Set<Line>();
let used = 0;
const keep = (line: Line) => {
  if (kept.has(line) || used + line.size > BUDGET) return;
  used += line.size;
  kept.add(line);
};
for (const kind of new Set(lines.map((l) => l.kind))) {
  keep(lines.find((l) => l.kind === kind)!);
}
while (queues.some((q) => q.length > 0)) {
  for (const queue of queues) {
    const next = queue.shift();
    if (next) keep(next);
  }
}
console.log(`${out}: ${write(out, kept)} of ${lines.length} files`);
