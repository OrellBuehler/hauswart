import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, inject, vi } from "vitest";
import type { CalendarProviderKind, IntegrationKind } from "#lib/api/enums.ts";
import { version } from "../../../package.json";
import {
  calendarProviders,
  financeProviders,
  hostPolicy,
  IntegrationError,
  integrations,
  notificationChannels,
  ownAdapters,
  type CalendarItem,
  type CalendarSession,
  type NotificationChannel,
  type ResolvedConnection,
} from "./adapters.ts";

/**
 * The API tests run against the Go server: `scripts/vitest-global-setup.ts` builds `cmd/testserver`, every test file starts
 * one, `useTestDB()` puts the database in a file both sides open, and `callRoute` sends requests over HTTP.
 */
declare module "vitest" {
  interface ProvidedContext {
    testServer: { binary: string; log: string };
  }
}

/** The settings a test can change between two requests. */
const ENV = /^(HAUSWART_(?!TEST_)|NODE_ENV$|ORIGIN$|DATABASE_PATH$)/;

let running: Promise<{ child: ChildProcess; port: number }> | null = null;
let lastEnv = "";
let directory: string | null = null;
let count = 0;

/*
 * What only this process can answer the Go server it asks here: the names of `hostPolicy.resolver`, the adapters a test
 * registered (`adapters.ts`; they run here, on the same database), and its log lines, which are replayed on
 * the console for tests that watch it.
 */
interface AdapterCall {
  kind: IntegrationKind;
  method: "validate" | "checkReferences" | "test" | "operation" | "financeSync";
  name: string;
  now?: number;
  baseUrl: string;
  config: Record<string, unknown>;
  connection: ResolvedConnection;
  query: Record<string, string>;
}

async function runFinanceSync(call: AdapterCall): Promise<unknown> {
  const { ok, stats, error } = await financeProviders
    .get(call.kind)!
    .sync({ now: call.now || Date.now() }, call.connection);
  return {
    result: {
      ok,
      stats,
      error: error && { code: error.code, message: error.message },
    },
  };
}

/** What `run` answered or failed with, as the Go server takes it. */
async function outcome(run: () => unknown): Promise<unknown> {
  try {
    return { result: await run() };
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    const known = err instanceof IntegrationError ? err : null;
    return {
      error: {
        code: known?.code ?? null,
        message: err.message,
        field: known?.field,
      },
    };
  }
}

function runAdapter(call: AdapterCall): Promise<unknown> {
  const adapter = integrations.get(call.kind)!;
  const ctx = () => ({ now: call.now || Date.now() });
  return outcome(() => {
    switch (call.method) {
      case "validate":
        return adapter.validate!(call);
      case "checkReferences":
        adapter.checkReferences!(ctx(), call.config);
        return null;
      case "test":
        return adapter.test(call.connection);
      case "operation": {
        const run = adapter.operations![call.name]!;
        return run(call.connection, call.query, ctx());
      }
    }
  });
}

interface CalendarCall {
  kind: CalendarProviderKind;
  method:
    | "listCalendars"
    | "open"
    | "fingerprint"
    | "listEvents"
    | "create"
    | "update"
    | "delete";
  connection: ResolvedConnection;
  config: Record<string, unknown>;
  calendarId: string;
  session: number;
  from: number;
  to: number;
  uid: string;
  item: CalendarItem;
}

/** The calendars the Go server has open in the providers of this process. */
const sessions: CalendarSession[] = [];

function runCalendar(call: CalendarCall): Promise<unknown> {
  const provider = calendarProviders.get(call.kind)!;
  const session = sessions[call.session]!;
  return outcome(async () => {
    switch (call.method) {
      case "listCalendars":
        return provider.listCalendars(call.connection);
      case "fingerprint":
        return provider.fingerprint?.(call.config) ?? "";
      case "open": {
        const opened = await provider.open(call.connection, call.calendarId);
        return {
          session: sessions.push(opened) - 1,
          name: opened.name,
          capabilities: opened.capabilities,
        };
      }
      case "listEvents":
        return session.listEvents({ from: call.from, to: call.to });
      case "create":
        return session.create(call.item);
      case "update":
        return session.update(call.uid, call.item);
      case "delete":
        return session.delete(call.uid);
    }
  });
}

async function answerHook(path: string, input: unknown): Promise<unknown> {
  if (path === "/log") {
    const { level, line } = input as {
      level: "info" | "warn" | "error";
      line: string;
    };
    console[level](line);
    return {};
  }
  if (path === "/resolve") {
    const { host } = input as { host: string };
    try {
      return { addresses: await hostPolicy.resolver!(host) };
    } catch (err) {
      return { error: String(err) };
    }
  }
  if (path === "/calendar") return runCalendar(input as CalendarCall);
  if (path === "/deliver") {
    const { channel, args } = input as {
      channel: string;
      args: Parameters<NotificationChannel["deliver"]>;
    };
    return outcome(() => notificationChannels.get(channel)!.deliver(...args));
  }
  const call = input as AdapterCall;
  return call.method === "financeSync"
    ? runFinanceSync(call)
    : runAdapter(call);
}

let hooks: ReturnType<typeof Bun.serve> | null = null;

function hookUrl(): string {
  if (!hooks) {
    hooks = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) =>
        Response.json(
          await answerHook(new URL(request.url).pathname, await request.json()),
        ),
    });
    hooks.unref();
  }
  return `http://127.0.0.1:${hooks.port}`;
}

/** What the server has to know about the test at the moment of a call: the host policy and what is registered here. */
const seams = () =>
  JSON.stringify({
    lenient: hostPolicy.lenient,
    resolver: hostPolicy.resolver !== null,
    adapters: integrations.all().map((adapter) => ({
      kind: adapter.kind,
      capabilities: adapter.describe().capabilities,
      validate: Boolean(adapter.validate),
      checkReferences: Boolean(adapter.checkReferences),
      operations: Object.keys(adapter.operations ?? {}),
    })),
    ownAdapters: [...ownAdapters],
    finance: financeProviders.all().map((p) => p.kind),
    calendars: calendarProviders.all().map((p) => p.kind),
    channels: notificationChannels.all().map((c) => c.name),
  });

afterAll(async () => {
  (await running)?.child.kill("SIGKILL");
  running = null;
  void hooks?.stop(true);
  hooks = null;
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = null;
  count = 0;
});

function start() {
  return new Promise<{ child: ChildProcess; port: number }>(
    (resolve, reject) => {
      const { binary, log } = inject("testServer");
      const child = spawn(binary, [], {
        stdio: ["pipe", "pipe", openSync(log, "a")],
        env: { ...process.env, APP_VERSION: version },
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
    Buffer.from(
      JSON.stringify({ env, now: clockNow(), hooks: hookUrl(), ...input }),
    ),
  );
  if (res.status !== 200)
    throw new Error(`The Go test server refused: ${res.body.toString()}`);
}

const clockNow = () => (vi.isFakeTimers() ? Date.now() : 0);

/** The file of a fresh, migrated database, opened by the server. */
export async function openSharedDatabase(): Promise<string> {
  directory ??= mkdtempSync(join(tmpdir(), "hauswart-go-"));
  const template = join(directory, "template.db");
  if (count === 0) await control({ migrate: template });
  count += 1;
  const path = join(directory, `${count}.db`);
  copyFileSync(template, path);
  await control({ database: path, reset: true });
  for (const end of ["", "-wal", "-shm"])
    rmSync(join(directory, `${count - 1}.db${end}`), { force: true });
  return path;
}

/** Runs one of the functions of cmd/testserver/core.go. */
export async function callCore(
  fn: string,
  { now, as }: { now?: number; as?: string },
  args: unknown[],
): Promise<unknown> {
  if (currentEnv() !== lastEnv) await control({});
  const res = await send(
    "/__core",
    "POST",
    { "x-test-seams": seams() },
    Buffer.from(JSON.stringify({ fn, now: now ?? clockNow(), as, args })),
  );
  if (res.status !== 200) throw new Error(res.body.toString().trim());
  return JSON.parse(res.body.toString());
}

/** Sends a request to the server as the app's origin sees it; answers what a fetch would. */
export async function sendToServer(
  request: Request,
  address: string,
): Promise<{ response: Response; setCookies: string[] }> {
  if (currentEnv() !== lastEnv) await control({});
  const url = new URL(request.url);
  const headers: Record<string, string> = {
    ...Object.fromEntries(request.headers),
    host: url.host,
    "x-test-protocol": url.protocol.slice(0, -1),
    "x-test-host": url.host,
    "x-test-address": address,
    "x-test-now": String(clockNow()),
    "x-test-seams": seams(),
  };
  const body = request.body
    ? new Uint8Array(await request.arrayBuffer())
    : undefined;
  if (body && !headers["content-length"])
    headers["content-length"] = String(body.length);
  const answer = await send(
    url.pathname + url.search,
    request.method,
    headers,
    body,
  );
  return {
    setCookies: answer.headers
      .filter(([k]) => k.toLowerCase() === "set-cookie")
      .map(([, v]) => v),
    response: new Response(
      [204, 304].includes(answer.status) || answer.body.length === 0
        ? null
        : new Uint8Array(answer.body),
      {
        status: answer.status,
        headers: answer.headers.filter(
          ([k]) => !/^(connection|transfer-encoding|date)$/i.test(k),
        ),
      },
    ),
  };
}
