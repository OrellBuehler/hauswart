import { z } from "zod";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  IDEMPOTENCY_REPLAYED_HEADER,
  SESSION_COOKIE,
} from "./constants";
import { ERROR_STATUS, type ErrorCode } from "./errors";
import { endpointList, type AnyEndpoint } from "./registry";
import { errorEnvelopeSchema, idempotencyKeySchema } from "./schemas/common";

export const API_VERSION = "1.0.0";

const IDEMPOTENCY_KEY_DOC = `A key you choose (${IDEMPOTENCY_KEY_MIN_LENGTH} to ${IDEMPOTENCY_KEY_MAX_LENGTH} characters, unique per person) that makes a retried request take effect once. See "Repeating a request" in the API description. Left out, the request is carried out every time.`;

const IDEMPOTENCY_API_DOC = `Repeating a request: the POST endpoints that change something for an authenticated caller take an optional \`${IDEMPOTENCY_KEY_HEADER}\` header (${IDEMPOTENCY_KEY_MIN_LENGTH} to ${IDEMPOTENCY_KEY_MAX_LENGTH} characters, chosen by the client, unique per person whatever credential they use). A request repeated with the same key and the same content (operation, path, query and body; a multipart body by its fields and the SHA-256 of each file) is not carried out again: the first answer comes back with status 200 (204 for an answer without a body) and the response header \`${IDEMPOTENCY_REPLAYED_HEADER}: true\`. The same key for another operation, other content or a caller with other privileges (another role or other scopes than the first request had: a stored answer is only repeated to a caller who may do what the first one did) is a 409 \`conflict\` whose \`details.code\` is \`idempotency_key_reused\`; the same request while the first is still being carried out is a 409 with \`details.code\` \`idempotency_in_progress\` and a \`Retry-After\` header (also \`details.retryAfterSeconds\`): the seconds left, at least 1, until a request that was cut off is carried out again, which is a minute after it began. A request that fails with any error leaves the key free, so a corrected retry under the same key works. A key that is not ${IDEMPOTENCY_KEY_MIN_LENGTH} to ${IDEMPOTENCY_KEY_MAX_LENGTH} characters, or a body nested more than 64 levels deep, is a 400 \`invalid_request\` (send the deep body without a key). Keys are kept for 90 days. An endpoint whose request body has its own \`idempotencyKey\` (cost entries, payments, receipts, task completions and skips) uses that one and ignores the header when the body carries a key. An endpoint takes no header, and lists none, where the answer holds a secret that is shown once (a password, an API token, an address), where a repeat must run again (a connection test, a sync, a revocation, booking a recurring cost that is due) or where nothing is written (a preview); the spreadsheet import takes none either, its rows have keys of their own.`;

type Json = Record<string, unknown>;

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  paths: Record<string, unknown>;
  [key: string]: unknown;
}

const REF_PREFIX = "#/components/schemas/";

function rewrite(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(rewrite);
  if (node && typeof node === "object") {
    const out: Json = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        out[key] = value.replace("#/$defs/", REF_PREFIX);
      } else if (key === "pattern" && "format" in node) {
        // date and date-time carry long validation regexes that only add noise to the document
        const format = (node as Json).format;
        if (format !== "date" && format !== "date-time") out[key] = value;
      } else {
        out[key] = rewrite(value);
      }
    }
    return out;
  }
  return node;
}

class Components {
  readonly schemas: Record<string, unknown> = {};

  /** Converts a Zod schema, moving every named sub-schema into components/schemas. */
  convert(schema: z.ZodType, io: "input" | "output"): Json {
    const generated = z.toJSONSchema(schema, {
      io,
      target: "draft-2020-12",
    }) as Json & { $defs?: Record<string, unknown> };
    const { $defs, ...root } = generated;
    delete root.$schema;
    for (const [name, def] of Object.entries($defs ?? {})) {
      const cleaned = rewrite(def);
      const existing = this.schemas[name];
      if (
        existing !== undefined &&
        JSON.stringify(existing) !== JSON.stringify(cleaned)
      ) {
        throw new Error(
          `Named schema "${name}" renders differently as input and output; use it on one side only`,
        );
      }
      this.schemas[name] = cleaned;
    }
    return rewrite(root) as Json;
  }
}

/** Error codes every endpoint of this shape can produce, plus the ones it declares. */
export function errorCodesFor(endpoint: AnyEndpoint): ErrorCode[] {
  const codes = new Set<ErrorCode>(["internal"]);
  if (endpoint.params || endpoint.query || endpoint.body) {
    codes.add("invalid_request");
  }
  if (endpoint.auth !== "public") {
    codes.add("unauthenticated");
    // the hook answers anonymous callers with this while no user exists
    codes.add("setup_required");
    codes.add("forbidden");
    if (endpoint.auth !== "bearer" && endpoint.method !== "GET") {
      codes.add("csrf_failed");
    }
  }
  if (endpoint.setsSession) codes.add("csrf_failed");
  if (endpoint.idempotencyKey) {
    codes.add("invalid_request");
    codes.add("conflict");
  }
  if (
    endpoint.auth === "bearer" ||
    endpoint.auth === "both" ||
    (endpoint.auth === "public" && endpoint.method !== "GET")
  ) {
    codes.add("rate_limited");
  }
  for (const code of endpoint.errors) codes.add(code);
  return [...codes];
}

function securityFor(endpoint: AnyEndpoint): Json[] {
  const bearer = { bearerAuth: [...endpoint.scopes] };
  switch (endpoint.auth) {
    case "public":
      return [];
    case "session":
      return [{ cookieAuth: [] }];
    case "bearer":
      return [bearer];
    case "both":
      return [{ cookieAuth: [] }, bearer];
  }
}

function operation(endpoint: AnyEndpoint, components: Components): Json {
  const parameters: Json[] = [];
  for (const [location, schema] of [
    ["path", endpoint.params],
    ["query", endpoint.query],
  ] as const) {
    if (!schema) continue;
    const json = components.convert(schema, "input");
    const required = new Set((json.required as string[] | undefined) ?? []);
    for (const [name, prop] of Object.entries(
      (json.properties as Record<string, Json> | undefined) ?? {},
    )) {
      parameters.push({
        name,
        in: location,
        required: location === "path" || required.has(name),
        schema: prop,
      });
    }
  }

  if (endpoint.idempotencyKey) {
    parameters.push({
      name: IDEMPOTENCY_KEY_HEADER,
      in: "header",
      required: false,
      description: IDEMPOTENCY_KEY_DOC,
      schema: components.convert(idempotencyKeySchema, "input"),
    });
  }

  const responses: Record<string, Json> = {};
  if (endpoint.responseType === "binary") {
    responses[String(endpoint.status)] = {
      description: "The file",
      headers: {
        "Content-Disposition": { schema: { type: "string" } },
        "Cache-Control": { schema: { type: "string" } },
        ...Object.fromEntries(
          Object.entries(endpoint.responseHeaders).map(([name, header]) => [
            name,
            {
              description: header.description,
              schema: { type: header.type ?? "string" },
            },
          ]),
        ),
      },
      content: Object.fromEntries(
        endpoint.contentTypes.map((type) => [
          type,
          { schema: { type: "string", format: "binary" } },
        ]),
      ),
    };
  } else if (endpoint.status === 204) {
    responses["204"] = { description: "No content" };
  } else {
    responses[String(endpoint.status)] = {
      description: "Success",
      content: {
        "application/json": {
          schema: components.convert(endpoint.response, "output"),
        },
      },
    };
  }
  if (endpoint.idempotencyKey) {
    const replayStatus = endpoint.status === 204 ? "204" : "200";
    const replayHeaders = {
      [IDEMPOTENCY_REPLAYED_HEADER]: {
        description:
          "`true` when the answer is the stored one of an earlier request with the same `Idempotency-Key`.",
        schema: { type: "string", enum: ["true"] },
      },
    };
    responses[replayStatus] = {
      ...(responses[replayStatus] ?? {
        ...responses[String(endpoint.status)],
        description: `Repeat of an earlier request with the same \`${IDEMPOTENCY_KEY_HEADER}\`: the stored answer`,
      }),
      headers: replayHeaders,
    };
  }
  const byStatus = new Map<number, ErrorCode[]>();
  for (const code of errorCodesFor(endpoint)) {
    const status = ERROR_STATUS[code];
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  for (const [status, codes] of [...byStatus].sort((a, b) => a[0] - b[0])) {
    responses[String(status)] = {
      description: `Error: ${codes.map((c) => `\`${c}\``).join(", ")}`,
      content: {
        "application/json": {
          schema: { $ref: `${REF_PREFIX}ErrorEnvelope` },
        },
      },
    };
  }

  if (endpoint.body) {
    for (const [status, reason] of [
      [413, "request body too large"],
      [415, "unsupported content type"],
    ] as const) {
      responses[String(status)] = {
        description: `Error: \`invalid_request\` (${reason})`,
        content: {
          "application/json": {
            schema: { $ref: `${REF_PREFIX}ErrorEnvelope` },
          },
        },
      };
    }
  }

  const op: Json = {
    operationId: endpoint.id,
    summary: endpoint.summary,
    ...(endpoint.description ? { description: endpoint.description } : {}),
    tags: [...endpoint.tags],
    security: securityFor(endpoint),
    ...(endpoint.scopes.length > 0
      ? { "x-required-scopes": [...endpoint.scopes] }
      : {}),
    ...(parameters.length > 0 ? { parameters } : {}),
    responses,
  };
  if (endpoint.body) {
    const mediaType =
      endpoint.bodyType === "multipart"
        ? "multipart/form-data"
        : "application/json";
    op.requestBody = {
      required: true,
      content: {
        [mediaType]: { schema: components.convert(endpoint.body, "input") },
      },
    };
  }
  return op;
}

/** OpenAPI 3.1 document for a set of endpoints. Pure and deterministic. */
export function buildOpenApiDocument(
  endpoints: readonly AnyEndpoint[] = endpointList,
): OpenApiDocument {
  const components = new Components();
  components.convert(errorEnvelopeSchema, "output");
  const paths: Record<string, Record<string, Json>> = {};
  for (const endpoint of endpoints) {
    paths[endpoint.path] ??= {};
    paths[endpoint.path][endpoint.method.toLowerCase()] = operation(
      endpoint,
      components,
    );
  }
  const tags = [...new Set(endpoints.flatMap((e) => e.tags))].map((name) => ({
    name,
  }));
  return {
    openapi: "3.1.0",
    info: {
      title: "hauswart API",
      version: API_VERSION,
      description: `Versioned JSON API of hauswart, used by the web app, the mobile app and integrations. Errors share one envelope: \`{ error: { code, message, details? } }\`. Cookie-authenticated requests that change state must send an \`Origin\` header equal to the app origin and \`Content-Type: application/json\`; bearer requests are exempt. ${IDEMPOTENCY_API_DOC}`,
    },
    tags,
    paths,
    components: {
      securitySchemes: {
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: SESSION_COOKIE,
          description: "Browser session cookie set by login or setup.",
        },
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description:
            "API token (`hw_...`) from `POST /api/v1/auth/token` or `POST /api/v1/tokens`. Listed scopes are required.",
        },
      },
      schemas: components.schemas,
    },
  };
}

/** The exact text committed as `docs/openapi.json`. */
export function serializeOpenApiDocument(document: OpenApiDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
