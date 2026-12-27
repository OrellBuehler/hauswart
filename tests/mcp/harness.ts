import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, inject } from "vitest";
import { createApiClient, type FetchLike } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { Scope } from "#lib/api/scopes.ts";
import { addDays, todayIn } from "#lib/dates.ts";
import { createCaller, createTestFetch } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { plainPng } from "#lib/testing/images.ts";

/**
 * The tools run in the Go MCP server: the test server started with `mcp`, which is `hauswart mcp` over stdio. It reaches
 * the server under test through a local port that forwards to a `fetch` a test can wrap.
 */

/** Serves `fetch` on a local port, as the address `http://localhost`. */
async function serve(fetch: FetchLike) {
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      try {
        const headers = new Headers();
        for (let i = 0; i < req.rawHeaders.length; i += 2)
          headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
        for (const name of ["connection", "content-length", "host"])
          headers.delete(name);
        const sent = Buffer.concat(chunks);
        const response = await fetch(`http://localhost${req.url}`, {
          method: req.method,
          headers: Object.fromEntries(headers),
          // Text stays text, so that a test can read what a tool sends.
          body:
            sent.length === 0
              ? undefined
              : /json|^text\//.test(headers.get("content-type") ?? "")
                ? sent.toString()
                : new Uint8Array(sent),
        });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        // The test build of the server turns this into a request that got no answer.
        res.writeHead(502, {
          "x-test-network-error": (error as Error).message,
        });
        res.end();
      }
    })();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** A block of a result that is not text: an image or an embedded resource. */
export type MediaBlock = { type: string } & Record<string, unknown>;

export interface Reply {
  isError: boolean;
  text: string;
  /** The JSON part of a result (after the summary line). */
  json: Record<string, unknown>;
  summary: string;
  /** Everything after the text block: images, embedded resources. */
  media: MediaBlock[];
}

/** Calls and replies are plain data; arrays of results are typed by the caller. */
export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function parseReply(result: {
  isError?: boolean;
  content: unknown;
}): Reply {
  const content = result.content as ({ type: string } & Record<
    string,
    unknown
  >)[];
  const text = content
    .filter((c) => c.type === "text")
    .map((c) => c.text as string)
    .join("\n");
  const [summary, ...rest] = text.split("\n\n");
  let json: Record<string, unknown> = {};
  if (!result.isError && rest.length > 0) {
    json = JSON.parse(rest.join("\n\n"));
  }
  return {
    isError: result.isError === true,
    text,
    json,
    summary,
    media: content.filter((c) => c.type !== "text"),
  };
}

/**
 * An MCP server connected to the server under test. Call once per describe block; every test gets a fresh database and
 * its own `connect()`.
 */
export function useMcp() {
  const db = useTestDB();
  const clients: Client[] = [];
  const ports: (() => void)[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    for (const close of ports.splice(0)) close();
  });

  /** A client of the MCP server that runs as `user`, with a token of its own. */
  async function attach(
    user: Awaited<ReturnType<typeof createTestUser>>,
    opts: {
      scopes?: Scope[];
      fetch?: (inner: FetchLike) => FetchLike;
      newKey?: () => string;
    } = {},
  ) {
    const { token, record } = createTestToken(user, {
      kind: "mcp",
      scopes: opts.scopes ?? ["read", "write"],
    });
    const inner = createTestFetch();
    const fetch = opts.fetch ? opts.fetch(inner) : inner;
    const listening = await serve(fetch);
    ports.push(listening.close);
    const client = new Client({ name: "test", version: "0.0.0" });
    clients.push(client);
    await client.connect(
      new StdioClientTransport({
        command: inject("testServer").binary,
        args: ["mcp"],
        env: {
          HAUSWART_URL: listening.url,
          HAUSWART_TOKEN: token,
          // A test that chooses the idempotency keys hands them over in advance.
          ...(opts.newKey && {
            HAUSWART_TEST_KEYS: Array.from({ length: 50 }, opts.newKey).join(),
          }),
        },
        stderr: "ignore",
      }),
    );
    const api = createApiClient(fetch, "http://localhost", { token });
    const household = await api.call(endpoints.householdGet);
    const server = {
      tools: (await client.listTools()).tools.map((t) => t.name),
      context: {
        api,
        household,
        today: () => todayIn(household.timezone, Date.now()),
      },
    };

    async function call(name: string, args: Record<string, unknown> = {}) {
      return parseReply(
        (await client.callTool({ name, arguments: args })) as never,
      );
    }
    /** `call` that fails the test on an error result and returns the JSON. */
    async function ok(name: string, args: Record<string, unknown> = {}) {
      const reply = await call(name, args);
      if (reply.isError) throw new Error(`${name} failed: ${reply.text}`);
      return reply.json as Json;
    }
    return { client, server, call, ok, token, tokenId: record.id };
  }

  async function connect(opts: Parameters<typeof attach>[1] = {}) {
    const anna = await createTestUser({ displayName: "Anna", role: "admin" });
    const ben = await createTestUser({ displayName: "Ben" });
    const first = await attach(anna, opts);
    const today = first.server.context.today();
    return {
      db,
      ...first,
      anna,
      ben,
      today,
      day: (offset: number) => addDays(today, offset),
      /** Another client of the same household, as one of its members (a second assistant, another person). */
      attach,
    };
  }

  return { connect, db };
}

/** What `hauswart mcp` says on its way out when it cannot connect with `token`. */
export async function connectionError(
  token: string,
  fetch: FetchLike = createTestFetch(),
): Promise<string> {
  const listening = await serve(fetch);
  const child = spawn(inject("testServer").binary, ["mcp"], {
    env: {
      ...process.env,
      HAUSWART_URL: listening.url,
      HAUSWART_TOKEN: token,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  const [code] = await once(child, "close");
  listening.close();
  if (code !== 1) throw new Error(`hauswart mcp ended with ${code}: ${said}`);
  return said;
}

export const everyDays = (every: number, startDate: string) => ({
  type: "interval",
  every,
  unit: "day",
  anchor: "completion",
  startDate,
});

export const oneOff = (date: string) => ({ type: "one_off", date });

/**
 * A vehicle (an asset of kind `vehicle`) with the given plate and details, for the tools that need
 * one. Returns its id.
 */
export async function createVehicle(
  session: {
    ok: (name: string, args?: Record<string, unknown>) => Promise<Json>;
    token: string;
  },
  name: string,
  plate: string | null = null,
  details: Record<string, unknown> = {},
): Promise<string> {
  const asset = await session.ok("create_asset", { name, kind: "vehicle" });
  if (plate !== null || Object.keys(details).length > 0) {
    await putVehicle(session.token, asset.id, { plate, ...details });
  }
  return asset.id as string;
}

/** Saves the vehicle details of an asset over the API, as the holder of a token. */
export async function putVehicle(
  token: string,
  assetId: string,
  json: Record<string, unknown>,
): Promise<void> {
  const { res, body } = await createCaller({ bearer: token })(
    "PUT",
    `/api/v1/assets/${assetId}/vehicle`,
    { json },
  );
  if (res.status !== 200) throw new Error(JSON.stringify(body));
}

/** What a test sets up over the API, as `user` in the browser; answers what the server does. */
export async function send(
  user: { id: string },
  method: string,
  path: string,
  json?: unknown,
): Promise<Json> {
  const { res, body } = await createCaller({
    session: loginTestUser(user).token,
  })(method, path, { json });
  if (!res.ok) throw new Error(`${method} ${path}: ${JSON.stringify(body)}`);
  return body as Json;
}

/** A receipt as the app queues it: uploaded over the API by `user`. */
export async function queueAiTask(
  user: { id: string },
  {
    bytes = plainPng(64, 48),
    filename = "beleg.png",
    type = "image/png",
    ...fields
  }: {
    bytes?: Buffer;
    filename?: string;
    type?: string;
    [field: string]: unknown;
  } = {},
): Promise<Json> {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], filename, { type }));
  for (const [name, value] of Object.entries({ kind: "receipt", ...fields }))
    form.set(name, String(value));
  const { res, body } = await createCaller({
    session: loginTestUser(user).token,
  })("POST", "/api/v1/ai-tasks", { form });
  if (res.status !== 201) throw new Error(JSON.stringify(body));
  return body as Json;
}
