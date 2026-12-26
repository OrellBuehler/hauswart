import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Runs the API tests against the Go server: `bun run test:go` runs those of the areas that are ported,
 * `bun run test:go <path> …` the ones named.
 */
const PORTED = [
  "src/routes/api/health",
  "src/routes/api/v1/auth",
  "src/routes/api/v1/me/password",
  "src/routes/api/v1/setup",
  "src/routes/api/v1/tokens",
  "src/routes/api/v1/users",
];

const dir = mkdtempSync(join(tmpdir(), "hauswart-testserver-"));
const server = join(dir, "testserver");
const run = (command: string, args: string[], env = {}) =>
  spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...env },
  }).status ?? 1;
try {
  const asked = process.argv.slice(2);
  process.exitCode =
    run("go", ["build", "-o", server, "./cmd/testserver"]) ||
    run(
      "bun",
      ["--bun", "vitest", "run", ...(asked.length > 0 ? asked : PORTED)],
      { HAUSWART_TEST_SERVER: server },
    );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
