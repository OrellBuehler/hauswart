import { isRedirect, type RequestEvent } from "@sveltejs/kit";
import { z } from "zod";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  IDEMPOTENCY_REPLAYED_HEADER,
} from "#lib/api/constants.ts";
import { ApiError } from "#lib/api/errors.ts";
import type { AnyEndpoint } from "#lib/api/registry.ts";
import { idempotencyKeySchema } from "#lib/api/schemas/common.ts";
import { todayInHouseholdZone } from "#lib/server/config.ts";
import { getDB } from "#lib/server/db.ts";
import { clientKey } from "#lib/server/auth/login.ts";
import {
  publicRequestLimiter,
  tokenRequestLimiter,
} from "#lib/server/auth/rate-limit.ts";
import {
  requirePrincipal,
  requireScopes,
  resolvePrincipal,
} from "#lib/server/auth/guards.ts";
import type { Principal } from "#lib/server/auth/types.ts";
import { privilegesOf, requestDigest } from "#lib/server/idempotency/digest.ts";
import {
  claimKey,
  completeKey,
  releaseKey,
  type Claim,
  type RunClaim,
} from "#lib/server/idempotency/keys.ts";
import { invalidField } from "#lib/server/service.ts";
import type { ContextFor } from "./context";
import { rateLimitedError, toApiError } from "./errors";

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;
type MaybePromise<T> = T | Promise<T>;

/** A non-default status for one response, e.g. `reply(202, body)`. */
export class Reply<T> {
  constructor(
    readonly status: number,
    readonly body: T,
  ) {}
}

export function reply<T>(status: number, body: T): Reply<T> {
  return new Reply(status, body);
}

export interface HandlerArgs<E extends AnyEndpoint> {
  ctx: ContextFor<E["auth"]>;
  params: Out<E["params"]>;
  query: Out<E["query"]>;
  body: Out<E["body"]>;
  /** For cookies and the client address only; never read request data from it. */
  event: RequestEvent;
}

type ResponseInput<E extends AnyEndpoint> = z.input<E["response"]>;

/**
 * JSON endpoints return the response body (or `reply(status, body)`); binary endpoints return a
 * finished `Response` (headers, status and body are theirs, `bind` only passes it through).
 */
export type HandlerResult<E extends AnyEndpoint> =
  E["responseType"] extends "binary"
    ? Response
    : ResponseInput<E> | Reply<ResponseInput<E>>;

export type Handler<E extends AnyEndpoint> = (
  args: HandlerArgs<E>,
) => MaybePromise<HandlerResult<E>>;

export type BoundHandler<E extends AnyEndpoint> = ((
  event: RequestEvent,
) => Promise<Response>) & { endpoint: E };

const SAFE_METHODS = new Set(["GET", "HEAD"]);
const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;
const MULTIPART_CONTENT_TYPE = /^multipart\/form-data\s*(;|$)/i;
const NO_STORE = { "cache-control": "no-store" };

class ResponseContractError extends Error {
  constructor(endpointId: string) {
    super(`Response of ${endpointId} does not match its schema`);
    this.name = "ResponseContractError";
  }
}

/** Response validation costs little but is only a development aid: off in production. */
function validatesResponses(): boolean {
  // Bun.env, not process.env: the bundler folds `process.env.NODE_ENV` at build time.
  return Bun.env.NODE_ENV !== "production";
}

function authorize(endpoint: AnyEndpoint, principal: Principal | null) {
  if (endpoint.auth === "public") return;
  const caller = requirePrincipal(principal);
  if (endpoint.auth === "session" && caller.auth !== "session") {
    throw new ApiError("forbidden", "This endpoint requires a browser session");
  }
  if (endpoint.auth === "bearer" && caller.auth !== "token") {
    throw new ApiError("forbidden", "This endpoint requires an API token");
  }
  requireScopes(caller, endpoint.scopes);
}

/**
 * Cookies are sent by browsers on cross-site requests, bearer tokens are not,
 * so only cookie-authenticated (or cookie-setting) state changes are checked:
 * the `Origin` header must be the app's own origin, and the body must be a
 * type a cross-site HTML form cannot send.
 */
function checkCsrf(
  endpoint: AnyEndpoint,
  principal: Principal | null,
  event: RequestEvent,
) {
  const { request, url } = event;
  if (SAFE_METHODS.has(request.method)) return;
  if (principal?.auth !== "session" && !endpoint.setsSession) return;

  if (request.headers.get("origin") !== url.origin) {
    throw new ApiError("csrf_failed", "Cross-origin request rejected");
  }
  const contentType = request.headers.get("content-type") ?? "";
  const accepted = endpoint.body
    ? (endpoint.bodyType === "multipart"
        ? MULTIPART_CONTENT_TYPE
        : JSON_CONTENT_TYPE
      ).test(contentType)
    : contentType === "" || JSON_CONTENT_TYPE.test(contentType);
  if (!accepted) {
    throw new ApiError("csrf_failed", "Unsupported content type");
  }
}

function payloadTooLarge(endpoint: AnyEndpoint): ApiError {
  return new ApiError("invalid_request", "Request body too large", {
    status: 413,
    ...(endpoint.tooLargeDetails
      ? { details: { ...endpoint.tooLargeDetails } }
      : {}),
  });
}

/** Reads the body, counting bytes as they arrive: a chunked body cannot outgrow the endpoint's `maxBodyBytes`. */
async function readBytes(
  request: Request,
  endpoint: AnyEndpoint,
): Promise<Buffer> {
  const max = endpoint.maxBodyBytes;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) throw payloadTooLarge(endpoint);
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw payloadTooLarge(endpoint);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function readText(
  request: Request,
  endpoint: AnyEndpoint,
): Promise<string> {
  return new TextDecoder().decode(await readBytes(request, endpoint));
}

async function readFormData(
  request: Request,
  endpoint: AnyEndpoint,
): Promise<FormData> {
  const bytes = await readBytes(request, endpoint);
  try {
    return await new Response(bytes as BodyInit, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    throw new ApiError(
      "invalid_request",
      "Body is not valid multipart/form-data",
    );
  }
}

/**
 * The most parts a multipart body may have. The widest request (`POST /ai-tasks`) sends nine, each once; a body of
 * thousands of tiny parts only costs work.
 */
const MAX_MULTIPART_PARTS = 32;

/** Entries by key: one value as it is, a repeated key as the list of its values (in linear time). */
function multiValueObject(entries: Iterable<[string, unknown]>) {
  const grouped = new Map<string, unknown[]>();
  for (const [key, value] of entries) {
    const values = grouped.get(key);
    if (values) values.push(value);
    else grouped.set(key, [value]);
  }
  return Object.fromEntries(
    [...grouped].map(([key, values]) => [
      key,
      values.length === 1 ? values[0] : values,
    ]),
  );
}

async function readBody(
  endpoint: AnyEndpoint,
  request: Request,
): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (endpoint.bodyType === "multipart") {
    if (!MULTIPART_CONTENT_TYPE.test(contentType)) {
      throw new ApiError("invalid_request", "Expected multipart/form-data", {
        status: 415,
      });
    }
    const form = await readFormData(request, endpoint);
    const entries: [string, unknown][] = [];
    for (const entry of form.entries()) {
      if (entries.length === MAX_MULTIPART_PARTS) {
        throw new ApiError(
          "invalid_request",
          `A multipart body has at most ${MAX_MULTIPART_PARTS} parts`,
        );
      }
      entries.push(entry);
    }
    return multiValueObject(entries);
  }
  if (!JSON_CONTENT_TYPE.test(contentType)) {
    throw new ApiError("invalid_request", "Expected application/json", {
      status: 415,
    });
  }
  const text = await readText(request, endpoint);
  if (text.trim() === "") {
    throw new ApiError("invalid_request", "Request body is required");
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    throw new ApiError("invalid_request", "Body is not valid JSON");
  }
}

interface Parsed {
  params: unknown;
  query: unknown;
  body: unknown;
  /** The body as it arrived, before the schema parsed it. */
  rawBody: unknown;
}

async function parseInput(
  endpoint: AnyEndpoint,
  event: RequestEvent,
): Promise<Parsed> {
  const issues: Record<string, unknown> = {};
  const parse = (
    source: string,
    schema: z.ZodType | undefined,
    raw: unknown,
  ) => {
    if (!schema) return undefined;
    const result = schema.safeParse(raw);
    if (result.success) return result.data;
    issues[source] = flatten(result.error);
    return undefined;
  };

  const params = parse("params", endpoint.params, event.params);
  const query = parse(
    "query",
    endpoint.query,
    multiValueObject(event.url.searchParams.entries()),
  );
  // Body last: a malformed or oversized body is reported even if params were fine.
  const rawBody = endpoint.body
    ? await readBody(endpoint, event.request)
    : undefined;
  const body = parse("body", endpoint.body, rawBody);

  if (Object.keys(issues).length > 0) {
    throw new ApiError("invalid_request", "Invalid request", {
      details: issues,
    });
  }
  return { params, query, body, rawBody };
}

/**
 * One source's issues as `{formErrors, fieldErrors}`, plus `unknownKeys` (only when there are any): the top-level keys a
 * strict schema does not know, by name, so a client can tell "this server does not know the field" (an older server)
 * without reading Zod's message text. Unknown keys inside a field stay that field's error.
 */
function flatten(error: z.ZodError) {
  const { formErrors, fieldErrors } = z.flattenError(error);
  const unknownKeys = error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys" && issue.path.length === 0
      ? issue.keys
      : [],
  );
  return {
    formErrors,
    fieldErrors,
    ...(unknownKeys.length > 0 ? { unknownKeys } : {}),
  };
}

/**
 * A binary endpoint's handler returns a finished `Response`; `bind` passes it through. Outside
 * production the status and content type are checked against the registry. A handler that sets
 * no `Cache-Control` gets `no-store`.
 */
function respondBinary(endpoint: AnyEndpoint, result: unknown): Response {
  if (!(result instanceof Response))
    throw new ResponseContractError(endpoint.id);
  if (validatesResponses()) {
    const type = (result.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    // 304 and an empty 202 or 204 (the MCP endpoint's answer to a notification) have no content type.
    const bodyless =
      result.status === 304 ||
      ((result.status === 202 || result.status === 204) &&
        result.body === null);
    if (!bodyless && (!result.ok || !endpoint.contentTypes.includes(type))) {
      throw new ResponseContractError(endpoint.id);
    }
  }
  if (result.headers.has("cache-control")) return result;
  const headers = new Headers(result.headers);
  headers.set("cache-control", "no-store");
  return new Response(result.body, { status: result.status, headers });
}

function respond(endpoint: AnyEndpoint, result: unknown): Response {
  if (endpoint.responseType === "binary")
    return respondBinary(endpoint, result);
  const status = result instanceof Reply ? result.status : endpoint.status;
  const body = result instanceof Reply ? result.body : result;
  if (validatesResponses()) {
    const check = endpoint.response.safeParse(body ?? null);
    if (!check.success) throw new ResponseContractError(endpoint.id);
  }
  if (status === 204) {
    return new Response(null, { status, headers: NO_STORE });
  }
  return Response.json(body, { status, headers: NO_STORE });
}

function errorResponse(endpoint: AnyEndpoint, err: unknown): Response {
  const apiError = toApiError(err);
  if (!apiError) {
    // Name and code only: messages and causes can contain user data.
    console.error(
      JSON.stringify({
        event: "api.error",
        endpoint: endpoint.id,
        name: err instanceof Error ? err.name : "NonError",
        code:
          typeof (err as { code?: unknown } | null)?.code === "string"
            ? (err as { code: string }).code
            : undefined,
      }),
    );
    return Response.json(
      new ApiError("internal", "Internal server error").toBody(),
      {
        status: 500,
        headers: NO_STORE,
      },
    );
  }
  const headers: Record<string, string> = { ...NO_STORE };
  // `details.retryAfterSeconds` is how an error says when to come back: a rate limit, a request that is still being carried out.
  const details = apiError.details as
    { retryAfterSeconds?: unknown } | undefined;
  if (typeof details?.retryAfterSeconds === "number") {
    headers["retry-after"] = String(details.retryAfterSeconds);
  }
  return Response.json(apiError.toBody(), {
    status: apiError.status,
    headers,
  });
}

/** The caller's own key in the request body (costs, settlements, receipts, completions) takes the place of the header. */
function bodyCarriesKey(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { idempotencyKey?: unknown }).idempotencyKey !== undefined
  );
}

/** The `Idempotency-Key` of a request the endpoint takes one on: null without one, a 400 for one that is not 8 to 128 characters. */
function idempotencyKeyOf(
  endpoint: AnyEndpoint,
  request: Request,
  body: unknown,
): string | null {
  if (!endpoint.idempotencyKey || bodyCarriesKey(body)) return null;
  const value = request.headers.get(IDEMPOTENCY_KEY_HEADER);
  if (value === null) return null;
  const parsed = idempotencyKeySchema.safeParse(value);
  if (!parsed.success) {
    throw invalidField(
      IDEMPOTENCY_KEY_HEADER,
      `Expected ${IDEMPOTENCY_KEY_MIN_LENGTH} to ${IDEMPOTENCY_KEY_MAX_LENGTH} characters.`,
      "header",
    );
  }
  return parsed.data;
}

/** The stored answer of a request that was carried out before: 200 (204 without a body) and `Idempotency-Replayed: true`. */
function replayResponse(claim: Extract<Claim, { kind: "replay" }>): Response {
  const headers = { ...NO_STORE, [IDEMPOTENCY_REPLAYED_HEADER]: "true" };
  if (claim.body === null || claim.status === 204) {
    return new Response(null, { status: 204, headers });
  }
  return new Response(claim.body, {
    status: 200,
    headers: { ...headers, "content-type": "application/json;charset=utf-8" },
  });
}

/** A log line of the key's bookkeeping: the endpoint and the kind of failure, never the key, the request or the answer. */
function logKeyEvent(event: string, endpoint: AnyEndpoint, err?: unknown) {
  console.error(
    JSON.stringify({
      event,
      endpoint: endpoint.id,
      ...(err === undefined
        ? {}
        : { name: err instanceof Error ? err.name : "NonError" }),
    }),
  );
}

/**
 * Keeps the answer for a repeat. A failure to keep it is logged and costs nothing else: the request itself was carried out.
 * A request that was taken over meanwhile (it was silent for a minute) cannot keep its answer: the one that took over does.
 */
async function remember(
  endpoint: AnyEndpoint,
  ctx: Parameters<typeof completeKey>[0],
  claim: RunClaim,
  response: Response,
): Promise<void> {
  try {
    const body = response.status === 204 ? null : await response.clone().text();
    if (!completeKey(ctx, claim, { status: response.status, body })) {
      logKeyEvent("idempotency.claim_lost", endpoint);
    }
  } catch (err) {
    logKeyEvent("idempotency.store_failed", endpoint, err);
  }
}

/** Frees the key of a request that failed, so a refused request spends no key. Never hides the failure that led here. */
function forget(endpoint: AnyEndpoint, claim: RunClaim): void {
  try {
    releaseKey({ db: getDB() }, claim);
  } catch (err) {
    logKeyEvent("idempotency.release_failed", endpoint, err);
  }
}

/**
 * Turns a registry entry plus a handler into a SvelteKit request handler:
 * authentication mode and scopes, CSRF, Zod parsing of params, query and
 * body, error mapping and (outside production) response validation. Route
 * files contain nothing but `export const GET = bind(endpoints.x, handler)`.
 */
export function bind<E extends AnyEndpoint>(
  endpoint: E,
  handler: Handler<E>,
): BoundHandler<E> {
  const run = async (event: RequestEvent): Promise<Response> => {
    let claimed: RunClaim | null = null;
    try {
      const principal = resolvePrincipal(event.locals);

      if (
        endpoint.auth === "public" &&
        !SAFE_METHODS.has(event.request.method)
      ) {
        const hit = publicRequestLimiter.hit(clientKey(event.getClientAddress));
        if (!hit.allowed) throw rateLimitedError(hit.retryAfterMs);
      }
      if (principal?.auth === "token") {
        const hit = tokenRequestLimiter.hit(principal.token.id);
        if (!hit.allowed) throw rateLimitedError(hit.retryAfterMs);
      }

      authorize(endpoint, principal);
      checkCsrf(endpoint, principal, event);
      const { params, query, body, rawBody } = await parseInput(
        endpoint,
        event,
      );

      const now = Date.now();
      const ctx = {
        db: getDB(),
        user: principal?.user ?? null,
        principal,
        now,
        today: todayInHouseholdZone(now),
      } as ContextFor<E["auth"]>;

      const key = idempotencyKeyOf(endpoint, event.request, body);
      if (key !== null && principal) {
        const claim = claimKey(
          { db: ctx.db, now },
          {
            userId: principal.user.id,
            key,
            operation: endpoint.id,
            digest: await requestDigest({
              operation: endpoint.id,
              path: event.url.pathname,
              query: event.url.searchParams,
              body: rawBody,
              privileges: privilegesOf(principal),
            }),
          },
        );
        if (claim.kind === "replay") return replayResponse(claim);
        claimed = claim;
      }

      const result = await handler({
        ctx,
        params: params as Out<E["params"]>,
        query: query as Out<E["query"]>,
        body: body as Out<E["body"]>,
        event,
      });
      const response = respond(endpoint, result);
      if (claimed !== null) {
        await remember(endpoint, { db: ctx.db, now }, claimed, response);
      }
      return response;
    } catch (err) {
      if (claimed !== null) forget(endpoint, claimed);
      if (isRedirect(err)) throw err;
      return errorResponse(endpoint, err);
    }
  };
  return Object.assign(run, { endpoint });
}
