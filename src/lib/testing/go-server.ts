import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, vi } from "vitest";
import type { AnyEndpoint } from "#lib/api/registry.ts";
import { isLenientHostPolicy } from "#lib/server/net/host-policy.ts";
import { migrateDatabase, openDatabase, type DB } from "#lib/server/db.ts";
import { APP_VERSION } from "#lib/server/version.ts";

/**
 * With `HAUSWART_TEST_SERVER` (the path of `cmd/testserver`, see `bun run test:go`) the route tests run against the Go
 * server: `useTestDB()` puts the database in a file both sides open, and `callRoute` sends the request over HTTP instead of
 * calling the handler.
 */
const BINARY = process.env.HAUSWART_TEST_SERVER;
export const usesGoServer = Boolean(BINARY);
/** The file its log goes to instead of the terminal. */
const LOG = process.env.HAUSWART_TEST_SERVER_LOG;

/** The settings a test can change between two requests. */
const ENV = /^(HAUSWART_(?!TEST_)|NODE_ENV$|ORIGIN$|DATABASE_PATH$)/;

let running: Promise<{ child: ChildProcess; port: number }> | null = null;
let lastEnv = "";
let directory: string | null = null;
let count = 0;

function start() {
  return new Promise<{ child: ChildProcess; port: number }>(
    (resolve, reject) => {
      const child = spawn(BINARY!, [], {
        stdio: ["pipe", "pipe", LOG ? openSync(LOG, "a") : "inherit"],
        env: { ...process.env, APP_VERSION },
      });
      let text = "";
      child.once("error", reject);
      child.stdout!.on("data", (chunk: Buffer) => {
        if (text.includes("\n")) return void process.stdout.write(chunk);
        text += chunk.toString();
        if (text.includes("\n"))
          resolve({ child, port: Number(text.split("\n")[0]) });
      });
      // It ends when its standard input does, that is with this process; nothing here waits for it.
      child.unref();
      for (const stream of [child.stdin, child.stdout])
        (stream as unknown as { unref?: () => void }).unref?.();
      afterAll(() => {
        child.kill("SIGKILL");
        running = null;
        if (directory) rmSync(directory, { recursive: true, force: true });
        directory = null;
        count = 0;
      });
    },
  );
}

interface Answer {
  status: number;
  headers: [string, string][];
  body: Buffer;
}

async function send(
  path: string,
  method: string,
  headers: Record<string, string>,
  body?: Uint8Array,
): Promise<Answer> {
  running ??= start();
  const { port } = await running;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", reject);
        res.on("end", () => {
          const pairs: [string, string][] = [];
          for (let i = 0; i < res.rawHeaders.length; i += 2)
            pairs.push([res.rawHeaders[i]!, res.rawHeaders[i + 1]!]);
          resolve({
            status: res.statusCode!,
            headers: pairs,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const currentEnv = () =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(process.env)
        .filter(([k]) => ENV.test(k))
        .sort(),
    ),
  );

async function control(input: Record<string, unknown>) {
  const env: Record<string, string | null> = JSON.parse(currentEnv());
  for (const name of Object.keys(lastEnv ? JSON.parse(lastEnv) : {}))
    env[name] ??= null;
  lastEnv = currentEnv();
  const res = await send(
    "/__control",
    "POST",
    {},
    Buffer.from(JSON.stringify({ env, now: clockNow(), ...input })),
  );
  if (res.status !== 200)
    throw new Error(`The Go test server refused: ${res.body.toString()}`);
}

const clockNow = () => (vi.isFakeTimers() ? Date.now() : 0);

/** A fresh, migrated database in a file, open here and in the Go server. */
export async function openSharedDatabase(): Promise<{ db: DB; path: string }> {
  directory ??= mkdtempSync(join(tmpdir(), "hauswart-go-"));
  const template = join(directory, "template.db");
  if (count === 0) {
    const db = openDatabase(template);
    migrateDatabase(db);
    db.$client.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.$client.close();
  }
  count += 1;
  const path = join(directory, `${count}.db`);
  copyFileSync(template, path);
  await control({ database: path, reset: true });
  return { db: openDatabase(path), path };
}

/** Sends a request to the Go server as the app's origin sees it; answers what a fetch would. */
export async function callGoServer(
  endpoint: AnyEndpoint | undefined,
  input: {
    url: URL;
    request: Request;
    params: Record<string, string>;
    cookies: { name: string; value: string }[];
    address: string;
  },
): Promise<{ response: Response; cookies: string[] }> {
  if (currentEnv() !== lastEnv) await control({});
  const { url, request, params } = input;
  const path = endpoint
    ? endpoint.path.replace(/\{(\w+)\}/g, (_, name: string) =>
        encodeURIComponent(params[name] ?? ""),
      )
    : url.pathname;
  const headers: Record<string, string> = {
    ...Object.fromEntries(request.headers),
    host: url.host,
    "x-test-protocol": url.protocol.slice(0, -1),
    "x-test-host": url.host,
    "x-test-address": input.address,
    "x-test-now": String(clockNow()),
    "x-test-lenient-hosts": String(isLenientHostPolicy()),
  };
  if (input.cookies.length > 0)
    headers.cookie = input.cookies
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  const body = request.body
    ? new Uint8Array(await request.arrayBuffer())
    : undefined;
  if (body && !headers["content-length"])
    headers["content-length"] = String(body.length);
  const answer = await send(path + url.search, request.method, headers, body);
  const cookies = answer.headers
    .filter(([k]) => k.toLowerCase() === "set-cookie")
    .map(([, v]) => v);
  const response = new Response(
    [204, 304].includes(answer.status) || answer.body.length === 0
      ? null
      : new Uint8Array(answer.body),
    {
      status: answer.status,
      headers: answer.headers.filter(
        ([k]) => !/^(connection|transfer-encoding|date)$/i.test(k),
      ),
    },
  );
  if (
    endpoint &&
    response.ok &&
    endpoint.responseType !== "binary" &&
    answer.status !== 204
  ) {
    const check = endpoint.response.safeParse(
      JSON.parse(answer.body.toString()),
    );
    if (!check.success)
      throw new Error(
        `The answer of ${endpoint.id} does not match its schema: ${check.error.message}`,
      );
  }
  return { response, cookies };
}
