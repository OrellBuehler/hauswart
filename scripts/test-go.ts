import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Runs the API tests against the Go server: `bun run test:go` runs all of them but the ones below,
 * `bun run test:go <path> …` the ones named. What the server complained about follows the results, each once.
 */
const API = ["src/routes/api"];

/** The first is not ported yet; the others reach into the process of the TypeScript server. */
const LEFT_OUT = [
  "src/routes/api/v1/costs/import.test.ts",
  "src/routes/api/v1/dashboard/dashboard.test.ts",
  "src/routes/api/v1/idempotency-header.test.ts",
  "src/routes/api/v1/notes-html.test.ts",
];

const dir = mkdtempSync(join(tmpdir(), "hauswart-testserver-"));
const server = join(dir, "testserver");
const log = join(dir, "server.log");
const run = (command: string, args: string[], env = {}) =>
  spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...env },
  }).status ?? 1;

/** Where a panic started: the first two places in this repository. */
const places = (stack: string) =>
  [...stack.slice(stack.indexOf("panic(")).matchAll(/\/(internal\/\S+:\d+)/g)]
    .map((m) => m[1])
    .filter((place) => !place.startsWith("internal/web/server.go"))
    .slice(0, 2)
    .join(" < ");

function complaints() {
  const seen = new Map<string, number>();
  for (const line of readFileSync(log, "utf8").split("\n")) {
    if (line === "") continue;
    let text = line;
    if (line.startsWith("{")) {
      const entry = JSON.parse(line) as Record<string, string>;
      if (entry.event === "server.panic")
        text = `panic: ${entry.message} (${places(entry.stack)})`;
      else if (entry.event !== "api.error") continue;
    }
    seen.set(text, (seen.get(text) ?? 0) + 1);
  }
  for (const [text, times] of [...seen].toSorted((a, b) => b[1] - a[1]))
    console.log(`${times}x ${text}`);
}

try {
  const asked = process.argv.slice(2);
  const all = [...API, ...LEFT_OUT.flatMap((path) => ["--exclude", path])];
  process.exitCode =
    run("go", ["build", "-o", server, "./cmd/testserver"]) ||
    run(
      "bun",
      ["--bun", "vitest", "run", ...(asked.length > 0 ? asked : all)],
      { HAUSWART_TEST_SERVER: server, HAUSWART_TEST_SERVER_LOG: log },
    );
  if (process.exitCode && existsSync(log)) complaints();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
