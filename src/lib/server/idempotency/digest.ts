import { createHash } from "node:crypto";
import { IDEMPOTENCY_KEY_HEADER } from "#lib/api/constants.ts";
import type { UserRole } from "#lib/api/enums.ts";
import type { Scope } from "#lib/api/scopes.ts";
import { invalidField } from "#lib/server/service.ts";

export interface DigestInput {
  operation: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  /** What the caller may do (`privilegesOf`): another privilege is another request. */
  privileges: string;
}

/**
 * How many lists and objects a body may be nested in to be read for a digest. The digest walks the body as the client sent
 * it (before the schema strips what it does not know), so a body with thousands of nested arrays must be refused, not
 * followed until the stack ends. No endpoint's body comes near this.
 */
export const MAX_DIGEST_DEPTH = 64;

const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

const tooDeep = () =>
  invalidField(
    IDEMPOTENCY_KEY_HEADER,
    `The body is nested more than ${MAX_DIGEST_DEPTH} levels deep; send it without an ${IDEMPOTENCY_KEY_HEADER}.`,
    "header",
  );

async function canonical(value: unknown, depth = 0): Promise<unknown> {
  if (value instanceof File) {
    return {
      $file: {
        name: value.name,
        size: value.size,
        sha256: sha256(new Uint8Array(await value.arrayBuffer())),
      },
    };
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DIGEST_DEPTH) throw tooDeep();
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await canonical(item, depth + 1));
    return items;
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = await canonical(
      (value as Record<string, unknown>)[key],
      depth + 1,
    );
  }
  return sorted;
}

/**
 * What a caller may do, for telling a repeat that the same caller makes from one that a caller with other privileges makes:
 * the role and the scopes the caller really holds (a token's capped by its owner's role), sorted. Not the kind of
 * credential: a browser session and a device token of the same person with the same scopes are the same caller. A handler
 * can check more than the registry's scopes (the scope for the owner of an attachment, an administrator for a household
 * connection or calendar), and a stored answer must not outlive the privileges that made it.
 */
export function privilegesOf(caller: {
  user: { role: UserRole };
  scopes: readonly Scope[];
}): string {
  return `${caller.user.role}:${[...caller.scopes].sort().join(" ")}`;
}

/**
 * What a request is, for telling a repeat from another request that reuses the key: the operation, the path with its
 * parameters, the query, the body as the client sent it (JSON with its keys in order, so a client that writes them in
 * another order is the same request; a multipart body by its fields and the SHA-256 of each file, since its boundary
 * differs from one encoding to the next) and the caller's privileges. Nothing here is stored but the hash. A body nested
 * deeper than `MAX_DIGEST_DEPTH` is a 400.
 */
export async function requestDigest(input: DigestInput): Promise<string> {
  const query = [...input.query.entries()].sort(([ak, av], [bk, bv]) =>
    ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
  );
  const body = input.body === undefined ? null : await canonical(input.body);
  return sha256(
    JSON.stringify([
      input.operation,
      input.path,
      query,
      body,
      input.privileges,
    ]),
  );
}
