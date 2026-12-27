import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { watch } from "node:fs";

/**
 * `bun dev`: Vite serves the web app with hot reload on port 5173 and passes everything else on to the Go server on port
 * 3000 (vite.config.ts), which is built again when its files change.
 */
const BINARY = ".svelte-kit/hauswart-dev";
const env = {
  NODE_ENV: "development",
  ORIGIN: "http://localhost:5173",
  HAUSWART_COOKIE_SECURE: "false",
  HAUSWART_TZ: "Europe/Zurich",
  ...process.env,
  PORT: "3000",
};

let server: ChildProcess | undefined;

function restart() {
  const built = spawnSync("go", ["build", "-o", BINARY, "./cmd/hauswart"], {
    stdio: "inherit",
  });
  if (built.status !== 0) return;
  const start = () => {
    server = spawn(BINARY, [], { stdio: "inherit", env });
  };
  if (server && server.exitCode === null) {
    server.once("exit", start);
    server.kill();
  } else start();
}

spawnSync("bun", ["scripts/i18n-compile.ts"], { stdio: "inherit" });
restart();
let pending: ReturnType<typeof setTimeout> | undefined;
for (const dir of ["cmd", "internal"])
  watch(dir, { recursive: true }, (_, file) => {
    if (!file?.endsWith(".go") || file.endsWith("_test.go")) return;
    clearTimeout(pending);
    pending = setTimeout(restart, 200);
  });

const vite = spawn("bun", ["--bun", "vite", "dev", ...process.argv.slice(2)], {
  stdio: "inherit",
});
vite.once("exit", (code) => {
  server?.kill();
  process.exit(code ?? 0);
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => vite.kill(signal));
