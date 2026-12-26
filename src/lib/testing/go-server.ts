import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, vi } from "vitest";
import {
  CALENDAR_PROVIDERS,
  INTEGRATION_KINDS,
  type CalendarProviderKind,
  type IntegrationKind,
} from "#lib/api/enums.ts";
import type { AnyEndpoint } from "#lib/api/registry.ts";
import { IntegrationError } from "#lib/server/connections/errors.ts";
import {
  getIntegration,
  type ResolvedConnection,
} from "#lib/server/connections/registry.ts";
import { financeProviders } from "#lib/server/finance/providers.ts";
import {
  isLenientHostPolicy,
  testHostResolver,
} from "#lib/server/net/host-policy.ts";
import {
  getChannel,
  registeredChannels,
  type ChannelAction,
  type DeliverableNotification,
  type NotificationRecipient,
} from "#lib/server/notifications/channels.ts";
import {
  getCalendarProvider,
  type CalendarItem,
  type CalendarSession,
} from "#lib/server/calendar-sync/provider.ts";
import { isSyncing } from "#lib/server/calendar-sync/sync.ts";
import {
  calendarTargets,
  connections,
  getDB,
  migrateDatabase,
  openDatabase,
  type DB,
} from "#lib/server/db.ts";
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

/*
 * What only this process can answer the Go server it asks here: the names of `setHostResolver`, the adapters a test
 * registered with `registerIntegration` and `registerFinanceProvider` and the channels of `registerNotificationChannel`
 * (they run here, on the same database), and its log lines, which are replayed on the console for tests that watch it.
 */
interface AdapterCall {
  kind: IntegrationKind;
  method: "validate" | "checkReferences" | "test" | "operation" | "financeSync";
  name: string;
  connectionId: string;
  now?: number;
  baseUrl: string;
  config: Record<string, unknown>;
  connection: ResolvedConnection;
  query: Record<string, string>;
}

async function runFinanceSync(call: AdapterCall): Promise<unknown> {
  const provider = financeProviders().find((p) => p.kind === call.kind)!;
  const db = getDB();
  const row = db
    .select()
    .from(connections)
    .where(eq(connections.id, call.connectionId))
    .get()!;
  const result = await provider.sync({ db, now: call.now || Date.now() }, row);
  return {
    result: {
      ...result,
      error: result.error && {
        code: result.error.code,
        message: result.error.message,
      },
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
  const adapter = getIntegration(call.kind)!;
  const ctx = () => ({ db: getDB(), now: call.now || Date.now() });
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
  const provider = getCalendarProvider(call.kind)!;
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

interface ChannelCall {
  name: string;
  notification: Omit<DeliverableNotification, "createdAt"> & {
    createdAt: number;
  };
  recipient: NotificationRecipient;
  actions: ChannelAction[];
  targets?: string[];
}

function runChannel(call: ChannelCall): Promise<unknown> {
  return outcome(() =>
    getChannel(call.name)!.deliver(
      {
        ...call.notification,
        createdAt: new Date(call.notification.createdAt),
      },
      call.recipient,
      { actions: call.actions, targets: call.targets },
    ),
  );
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
      return { addresses: await testHostResolver()!(host) };
    } catch (err) {
      return { error: String(err) };
    }
  }
  if (path === "/calendar") return runCalendar(input as CalendarCall);
  if (path === "/channel") return runChannel(input as ChannelCall);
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

/** The adapters registered at the moment, as the Go server has to know them. */
const adapters = () =>
  INTEGRATION_KINDS.flatMap((kind) => {
    const adapter = getIntegration(kind);
    return adapter
      ? [
          {
            kind,
            capabilities: adapter.describe().capabilities,
            validate: Boolean(adapter.validate),
            checkReferences: Boolean(adapter.checkReferences),
            operations: Object.keys(adapter.operations ?? {}),
          },
        ]
      : [];
  });

/** The calendar providers registered at the moment, and the targets a run here holds the lock of. */
function calendars(): Record<string, string> {
  const kinds = CALENDAR_PROVIDERS.filter((kind) => getCalendarProvider(kind));
  if (kinds.length === 0) return {};
  const locked = getDB()
    .select({ id: calendarTargets.id })
    .from(calendarTargets)
    .all()
    .flatMap(({ id }) => (isSyncing(id) ? [id] : []));
  return {
    "x-test-calendars": JSON.stringify(kinds),
    "x-test-locked-targets": locked.join(","),
  };
}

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
    },
  );
}

// Registered while the test file is collected: a hook added from inside a test never runs.
if (BINARY) {
  afterAll(async () => {
    (await running)?.child.kill("SIGKILL");
    running = null;
    void hooks?.stop(true);
    hooks = null;
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = null;
    count = 0;
  });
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
    "x-test-integrations": JSON.stringify(adapters()),
    "x-test-channels": JSON.stringify(registeredChannels()),
    "x-test-finance-providers": JSON.stringify(
      financeProviders().map((p) => p.kind),
    ),
    ...calendars(),
  };
  if (testHostResolver()) headers["x-test-resolver"] = "1";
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
