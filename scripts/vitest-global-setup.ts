import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

const run = (command: string, args: string[]) => {
  if (spawnSync(command, args, { stdio: "inherit" }).status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed`);
};

/** Where a panic started: the first two places in this repository. */
const places = (stack: string) =>
  [...stack.slice(stack.indexOf("panic(")).matchAll(/\/(internal\/\S+:\d+)/g)]
    .map((m) => m[1])
    .filter((place) => !place.startsWith("internal/web/server.go"))
    .slice(0, 2)
    .join(" < ");

/** What the server under test could not cope with, each complaint once: a failed test only sees a 500. */
function complaints(log: string): string[] {
  const seen = new Map<string, number>();
  for (const line of readFileSync(log, "utf8").split("\n")) {
    if (line === "") continue;
    let text = line;
    if (line.startsWith("{")) {
      const entry = JSON.parse(line) as Record<string, string>;
      if (entry.event !== "server.panic") continue;
      text = `panic: ${entry.message} (${places(entry.stack!)})`;
    }
    seen.set(text, (seen.get(text) ?? 0) + 1);
  }
  return [...seen]
    .toSorted((a, b) => b[1] - a[1])
    .map(([text, times]) => `${times}x ${text}`);
}

export default function setup(project: TestProject) {
  run("bun", ["scripts/i18n-compile.ts"]);
  const dir = mkdtempSync(join(tmpdir(), "hauswart-testserver-"));
  const binary = join(dir, "testserver");
  const log = join(dir, "server.log");
  // mcptest: the tests of the MCP tools choose idempotency keys and cut the network.
  run("go", ["build", "-tags", "mcptest", "-o", binary, "./cmd/testserver"]);
  project.provide("testServer", { binary, log });
  return () => {
    if (existsSync(log)) complaints(log).forEach((line) => console.log(line));
    rmSync(dir, { recursive: true, force: true });
  };
}
