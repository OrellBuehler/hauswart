import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach } from "vitest";
import { createApiClient, type FetchLike } from "../../src/lib/api/client";
import { endpoints } from "../../src/lib/api/registry";
import type { Scope } from "../../src/lib/api/scopes";
import { putVehicleRequestSchema } from "../../src/lib/api/schemas/vehicles";
import { addDays, todayIn } from "../../src/lib/dates";
import { createInProcessFetch } from "../../src/lib/testing/api";
import { createTestToken, createTestUser } from "../../src/lib/testing/auth";
import { useTestDB } from "../../src/lib/testing/db";
import type { ServiceContext } from "../../src/lib/server/service";
import { putVehicle } from "../../src/lib/server/vehicles/vehicles";
import { createHauswartServer, type ConnectOptions } from "./server";

/**
 * With `HAUSWART_TEST_MCP` (the path of `hauswart` built with `go build -tags mcptest`) the tools run in the Go MCP
 * server: `hauswart mcp` over stdio, which reaches the in-process hauswart through a local port. `opts.tools` adds
 * tools written in TypeScript, so such a server is the TypeScript one either way.
 */
const BINARY = process.env.HAUSWART_TEST_MCP;

/** Serves `fetch` on a local port, as the address `http://localhost`. */
async function serve(fetch: FetchLike) {
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      try {
        const headers: Record<string, string> = {};
        for (const name of ["authorization", "accept", "content-type"]) {
          const value = req.headers[name];
          if (typeof value === "string") headers[name] = value;
        }
        const response = await fetch(`http://localhost${req.url}`, {
          method: req.method,
          headers,
          body: chunks.length ? Buffer.concat(chunks).toString() : undefined,
        });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        // The test build of the binary turns this into a request that got no answer.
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
 * An MCP server connected to an in-process hauswart (real routes, real hook,
 * in-memory database) through the SDK's in-memory transport. Call once per
 * describe block; every test gets a fresh database and its own `connect()`.
 */
export function useMcp() {
  const db = useTestDB();
  const clients: Client[] = [];
  const servers: (() => void)[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    for (const close of servers.splice(0)) close();
  });

  /** The Go server for `token`, with what the tests read of the TypeScript server object. */
  async function spawn(
    client: Client,
    token: string,
    fetch: FetchLike,
    newKey?: () => string,
  ) {
    const api = createApiClient(fetch, "http://localhost", { token });
    const listening = await serve(fetch);
    servers.push(listening.close);
    await client.connect(
      new StdioClientTransport({
        command: BINARY!,
        args: ["mcp"],
        env: {
          HAUSWART_URL: listening.url,
          HAUSWART_TOKEN: token,
          // A test that chooses the idempotency keys hands them over in advance.
          ...(newKey && {
            HAUSWART_TEST_KEYS: Array.from({ length: 50 }, newKey).join(),
          }),
        },
        stderr: "ignore",
      }),
    );
    const household = await api.call(endpoints.householdGet);
    return {
      tools: (await client.listTools()).tools.map((t) => t.name),
      context: {
        api,
        household,
        today: () => todayIn(household.timezone, Date.now()),
      },
    };
  }

  /** A client connected to the in-process server as `user`, with a token of its own. */
  async function attach(
    user: Awaited<ReturnType<typeof createTestUser>>,
    opts: {
      scopes?: Scope[];
      tools?: ConnectOptions["tools"];
      fetch?: (inner: FetchLike) => FetchLike;
      newKey?: () => string;
    } = {},
  ) {
    const { token, record } = createTestToken(user, {
      kind: "mcp",
      scopes: opts.scopes ?? ["read", "write"],
    });
    const inner = createInProcessFetch();
    const fetch = opts.fetch ? opts.fetch(inner) : inner;
    const client = new Client({ name: "test", version: "0.0.0" });
    clients.push(client);
    let server;
    if (BINARY && !opts.tools) {
      server = await spawn(client, token, fetch, opts.newKey);
    } else {
      const local = await createHauswartServer({
        url: "http://localhost",
        token,
        fetch,
        newKey: opts.newKey,
        tools: opts.tools,
      });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await local.server.connect(serverSide);
      await client.connect(clientSide);
      server = local;
    }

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

  async function connect(
    opts: {
      scopes?: Scope[];
      tools?: ConnectOptions["tools"];
      fetch?: (inner: FetchLike) => FetchLike;
      newKey?: () => string;
    } = {},
  ) {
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
    db: { db: ServiceContext["db"] };
  },
  name: string,
  plate: string | null = null,
  details: Record<string, unknown> = {},
): Promise<string> {
  const asset = await session.ok("create_asset", { name, kind: "vehicle" });
  if (plate !== null || Object.keys(details).length > 0) {
    putVehicle(
      { db: session.db.db, now: Date.now() },
      asset.id,
      putVehicleRequestSchema.parse({ plate, ...details }),
    );
  }
  return asset.id as string;
}
