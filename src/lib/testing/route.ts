import type { AnyEndpoint } from "#lib/api/registry.ts";
import { SESSION_COOKIE } from "#lib/api/constants.ts";
import { FakeCookies } from "./cookies.ts";
import { sendToServer } from "./go-server.ts";

export interface CallOptions {
  /** The address; of an endpoint only its query counts. */
  url?: string;
  params?: Record<string, string>;
  method?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  /** Session token (from `loginTestUser`), sent as the session cookie. */
  session?: string;
  /** API token plaintext, sent as `Authorization: Bearer`. */
  bearer?: string;
  /** JSON request body; sets `content-type: application/json`. */
  json?: unknown;
  /** Raw body, for malformed-input tests. */
  rawBody?: string | Uint8Array;
  form?: Record<string, string | File> | FormData;
  /** `Origin` header. Defaults to the app origin on state-changing requests; null sends none. */
  origin?: string | null;
  /** The address of the client. */
  ip?: string;
}

export interface RouteResult {
  res: Response;
  /** Parsed JSON, text for other text types, bytes (`Uint8Array`) for files; null when empty. */
  body: unknown;
  /** The answer's body as it came. */
  bytes: Uint8Array;
  cookies: FakeCookies;
}

/**
 * Sends a request to the server under test: to an endpoint of the registry, whose answer has to match its schema, or
 * with null to the address given. Same-origin and JSON headers are filled in unless overridden.
 */
export async function callRoute(
  endpoint: AnyEndpoint | null,
  opts: CallOptions = {},
): Promise<RouteResult> {
  const { json, rawBody, form, origin, params = {} } = opts;
  const url = new URL(opts.url ?? "http://localhost/");
  if (endpoint) {
    url.pathname = endpoint.path.replace(/\{(\w+)\}/g, (_, name: string) =>
      encodeURIComponent(params[name] ?? ""),
    );
  }
  const hasBody =
    json !== undefined || rawBody !== undefined || form !== undefined;
  const method = opts.method ?? endpoint?.method ?? (hasBody ? "POST" : "GET");
  const headers = new Headers(opts.headers);
  if (json !== undefined || rawBody !== undefined) {
    if (!headers.has("content-type"))
      headers.set("content-type", "application/json");
  }
  if (opts.bearer) headers.set("authorization", `Bearer ${opts.bearer}`);
  if (origin) headers.set("origin", origin);
  else if (origin !== null && !headers.has("origin") && method !== "GET")
    headers.set("origin", url.origin);

  let body: BodyInit | undefined;
  if (form instanceof FormData) body = form;
  else if (form) {
    body = new FormData();
    for (const [k, v] of Object.entries(form)) body.append(k, v);
  } else if (rawBody !== undefined) body = rawBody as BodyInit;
  else if (json !== undefined) body = JSON.stringify(json);

  const cookies = new FakeCookies({
    ...(opts.session ? { [SESSION_COOKIE]: opts.session } : {}),
    ...opts.cookies,
  });
  if (cookies.jar.size > 0 && !headers.has("cookie"))
    headers.set("cookie", cookies.header());
  const { response: res, setCookies } = await sendToServer(
    new Request(url, { method, headers, body }),
    opts.ip ?? "203.0.113.7",
  );
  setCookies.forEach((header) => cookies.store(header));

  const bytes = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "";
  let content: unknown = null;
  if (
    /^(image|model\/gltf-binary|application\/(pdf|octet-stream))/i.test(type)
  ) {
    content = bytes.length > 0 ? bytes : null;
  } else if (bytes.length > 0) {
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    try {
      content = JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      content = text;
    }
  }
  if (
    endpoint &&
    res.ok &&
    res.status !== 204 &&
    endpoint.responseType !== "binary"
  ) {
    const check = endpoint.response.safeParse(content);
    if (!check.success)
      throw new Error(
        `The answer of ${endpoint.id} does not match its schema: ${check.error.message}`,
      );
  }
  return { res, body: content, bytes, cookies };
}
