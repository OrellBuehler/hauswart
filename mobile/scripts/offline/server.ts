import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiClient } from "../../../src/lib/api/client.ts";
import { endpoints } from "../../../src/lib/api/registry.ts";
import { sleep, until } from "./device.ts";

const ROOT = join(import.meta.dirname, "../../..");
const SERVER_PORT = 3200;
const PROXY_PORT = 3201;
const HARNESS = "offline-check";

/**
 * What the proxy does to a request:
 * - `drop`: the server never sees it, the connection just ends
 * - `lose-answer`: the server carries it out, the answer never arrives
 * - `hold-answer`: the same, but the connection stays open (the app keeps waiting)
 * - a page: something in between answers instead of the server
 */
export type Fault =
  | "drop"
  | "lose-answer"
  | "hold-answer"
  | { status: number; type: string; body: string };

export interface Seen {
  method: string;
  path: string;
  key: string;
  status: number | null;
}

export type Rule = (request: {
  method: string;
  path: string;
}) => Fault | undefined;

function startProxy() {
  const seen: Seen[] = [];
  let rule: Rule = () => undefined;
  const proxy = http.createServer((request, response) => {
    const method = request.method ?? "GET";
    const path = (request.url ?? "/").split("?")[0];
    const entry: Seen = {
      method,
      path,
      key: String(request.headers["idempotency-key"] ?? ""),
      status: null,
    };
    seen.push(entry);
    const fault = rule({ method, path });
    if (fault === "drop") {
      request.socket.destroy();
      return;
    }
    if (typeof fault === "object") {
      request.resume();
      request.on("end", () => {
        response.writeHead(fault.status, { "content-type": fault.type });
        response.end(fault.body);
      });
      return;
    }
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: SERVER_PORT,
        method,
        path: request.url,
        headers: request.headers,
      },
      (answer) => {
        entry.status = answer.statusCode ?? null;
        if (fault) {
          answer.resume();
          answer.on("end", () => {
            if (fault === "lose-answer") request.socket.destroy();
          });
          return;
        }
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on("error", () => request.socket.destroy());
    request.pipe(upstream);
  });
  proxy.listen(PROXY_PORT, "0.0.0.0");
  return {
    seen,
    setRule(next: Rule) {
      rule = next;
    },
    stop() {
      proxy.closeAllConnections();
      proxy.close();
    },
  };
}

function sessionClient(url: string) {
  let cookie = "";
  return createApiClient(async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", url);
    if (cookie) headers.set("Cookie", cookie);
    const response = await fetch(input, { ...init, headers });
    const set = response.headers.getSetCookie().map((c) => c.split(";")[0]);
    if (set.length > 0) cookie = set.join("; ");
    return response;
  }, url);
}

/** The built server with the demo household, a proxy in front of it for the app, and a client that bypasses the proxy. */
export async function startServer(logFile: string) {
  const dir = mkdtempSync(join(tmpdir(), "hauswart-offline-"));
  mkdirSync(join(dir, "files"));
  const url = `http://127.0.0.1:${SERVER_PORT}`;
  const log = openSync(logFile, "w");
  const child = Bun.spawn(["bun", "./build/start.js"], {
    cwd: ROOT,
    stdin: "ignore",
    stdout: log,
    stderr: log,
    env: {
      ...process.env,
      PORT: String(SERVER_PORT),
      ORIGIN: url,
      NODE_ENV: "production",
      HAUSWART_COOKIE_SECURE: "false",
      HAUSWART_TZ: "Europe/Zurich",
      HAUSWART_SECRET_KEY: randomBytes(32).toString("base64"),
      DATABASE_PATH: join(dir, "hauswart.db"),
      HAUSWART_FILES_DIR: join(dir, "files"),
      HAUSWART_BACKUP_DIR: join(dir, "backup"),
    },
  });
  await until(
    "the server to start",
    async () => {
      try {
        // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the server this script started on this machine
        return (await fetch(`${url}/api/health`)).ok;
      } catch {
        return false;
      }
    },
    60,
  );

  const demoFile = join(dir, "demo.json");
  const demo = Bun.spawnSync(
    [
      "bun",
      "scripts/demo.ts",
      "--url",
      url,
      "--locale",
      "en",
      "--out",
      demoFile,
    ],
    { cwd: ROOT, stdout: "ignore", stderr: "pipe" },
  );
  if (demo.exitCode !== 0)
    throw new Error(`The demo household failed: ${demo.stderr}`);
  const { username, password, links } = JSON.parse(
    readFileSync(demoFile, "utf8"),
  ) as { username: string; password: string; links: Record<string, string> };

  const { token } = await createApiClient(fetch, url).call(
    endpoints.authToken,
    {
      body: { username, password, deviceName: HARNESS },
    },
  );
  const session = sessionClient(url);
  await session.call(endpoints.authLogin, { body: { username, password } });
  const proxy = startProxy();

  return {
    api: createApiClient(fetch, url, { token }),
    links,
    seen: proxy.seen,
    setRule: proxy.setRule,
    /** What a debug build of the app needs to sign in by itself (MainActivity.startScreenshots). */
    signIn: {
      screenshot_server: `http://10.0.2.2:${PROXY_PORT}`,
      screenshot_username: username,
      screenshot_password: password,
      screenshot_locale: "en",
    },
    async endAppSessions() {
      const { items } = await session.call(endpoints.tokensList);
      const mine = items.filter(
        (item) => item.kind === "mobile" && item.name !== HARNESS,
      );
      if (mine.length === 0) throw new Error("The app has no device token");
      for (const item of mine)
        await session.call(endpoints.tokensRevoke, { params: { id: item.id } });
    },
    async stop() {
      proxy.stop();
      child.kill();
      await Promise.race([child.exited, sleep(5000)]);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type Server = Awaited<ReturnType<typeof startServer>>;
