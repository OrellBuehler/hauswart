import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * Writes down what the functions of a TypeScript module answer to every call its unit tests make, for the Go port:
 *
 *   bun scripts/golden/record.ts <out.json.gz> <module>[,<module>...] <test path> [<test path> ...] [--max <calls per function>]
 *
 * The file has one line per call: {"fn", "args", "out"} or {"fn", "args", "throws"}. internal/golden reads it in the Go
 * tests. A module is a path like src/lib/tasks/engine/evaluate.ts.
 *
 * A service (its first argument is a context or the database) is written down with the rows of the database before the
 * call and those of every table it changed: "now", "before", "after". golden.ReplayDB replays those.
 */
const args = process.argv.slice(2);
const at = args.indexOf("--max");
const max = at < 0 ? 400 : Number(args.splice(at, 2)[1]);
const [out, modules, ...tests] = args;
if (!out || !modules || tests.length === 0) {
  throw new Error("usage: record.ts <out> <modules> <tests...>");
}
const dir = mkdtempSync(join(tmpdir(), "golden-"));
try {
  const run = spawnSync(
    "bun",
    [
      "--bun",
      "vitest",
      "run",
      "--config",
      "scripts/golden/vitest.config.ts",
      ...tests,
    ],
    {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, GOLDEN_MODULES: modules, GOLDEN_OUT: dir },
    },
  );
  process.stdout.write(run.stdout.toString().split("\n").slice(-8).join("\n"));
  const byFunction = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const name of readdirSync(dir)) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (line === "" || seen.has(line)) continue;
      seen.add(line);
      const { fn } = JSON.parse(line) as { fn: string };
      byFunction.set(fn, [...(byFunction.get(fn) ?? []), line]);
    }
  }
  const lines: string[] = [];
  for (const [fn, all] of [...byFunction].sort()) {
    // Evenly picked, so that a function the tests call in a loop does not fill the file.
    all.sort();
    const step = Math.max(1, all.length / max);
    const kept: string[] = [];
    for (let i = 0; i < all.length; i += step) kept.push(all[Math.floor(i)]!);
    console.log(`${fn}: ${kept.length} of ${all.length} calls`);
    lines.push(...kept);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, gzipSync(lines.join("\n") + "\n", { level: 9 }));
  console.log(`${out}: ${lines.length} calls`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
