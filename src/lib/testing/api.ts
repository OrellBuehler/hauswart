import type { FetchLike } from "#lib/api/client.ts";
import { endpointList, type AnyEndpoint } from "#lib/api/registry.ts";
import { callRoute, type CallOptions, type RouteResult } from "./route.ts";

const patterns = endpointList
  .map((endpoint) => {
    const names: string[] = [];
    const source = endpoint.path
      .replace(/[.*+?^$()|[\]\\]/g, "\\$&")
      .replace(/\{(\w+)\}/g, (_, name: string) => {
        names.push(name);
        return "([^/]+)";
      });
    return { endpoint, names, pattern: new RegExp(`^${source}$`) };
  })
  // Literal segments first, so `/tasks/preview` wins over `/tasks/{id}`.
  .sort((a, b) => a.names.length - b.names.length);

function findEndpoint(method: string, pathname: string) {
  for (const { endpoint, names, pattern } of patterns) {
    const hit = endpoint.method === method && pattern.exec(pathname);
    if (hit) {
      return {
        endpoint: endpoint as AnyEndpoint,
        params: Object.fromEntries(
          names.map((name, i) => [name, decodeURIComponent(hit[i + 1]!)]),
        ),
      };
    }
  }
  return null;
}

/** A `fetch` that reaches the server under test, so the typed client, a script or a page's `load` can be tested. */
export function createTestFetch(
  auth: { session?: string; bearer?: string } = {},
): FetchLike {
  return async (input, init = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    const { res, bytes } = await callRoute(null, {
      ...auth,
      url: new URL(input, "http://localhost").toString(),
      method: init.method?.toUpperCase(),
      headers,
      ...(typeof init.body === "string" || init.body instanceof Uint8Array
        ? { rawBody: init.body }
        : {}),
      ...(init.body instanceof FormData ? { form: init.body } : {}),
    });
    return new Response(bytes.length > 0 ? (bytes as BodyInit) : null, res);
  };
}

type Auth = { session: string } | { bearer: string };

export interface ApiCall {
  (
    method: string,
    path: string,
    opts?: Omit<
      CallOptions,
      "method" | "url" | "session" | "bearer" | "params"
    >,
  ): Promise<RouteResult>;
}

/** `call("POST", "/api/v1/rooms", { json })` as the holder of a session or a token. */
export function createCaller(auth: Auth): ApiCall {
  return (method, path, opts = {}) => {
    const url = new URL(path, "http://localhost");
    const found = findEndpoint(method, url.pathname);
    if (!found) throw new Error(`No endpoint for ${method} ${url.pathname}`);
    return callRoute(found.endpoint, {
      ...opts,
      url: url.toString(),
      params: found.params,
      ...auth,
    });
  };
}

export const errorCode = (r: { body: unknown }): string | undefined =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;

/** The `details.code` of an error answer: which kind of 409 it is, where an endpoint tells. */
export const errorDetailCode = (r: { body: unknown }): string | undefined =>
  (r.body as { error?: { details?: { code?: string } } } | null)?.error?.details
    ?.code;
