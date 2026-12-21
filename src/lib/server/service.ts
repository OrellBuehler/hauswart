import { ApiError } from "#lib/api/errors.ts";
import type { DB } from "./db";

/** What a service needs from the request: the database and the instant to work as of. */
export interface ServiceContext {
  db: DB;
  /** ms since epoch; tests inject it, requests pass `Date.now()`. */
  now: number;
}

export function notFound(what: string): ApiError {
  return new ApiError("not_found", `${what} not found`);
}

export function forbidden(message: string): ApiError {
  return new ApiError("forbidden", message);
}

export function conflict(message: string, details?: unknown): ApiError {
  return new ApiError(
    "conflict",
    message,
    details === undefined ? {} : { details },
  );
}

/** A 400 in the same shape as a schema failure, for checks only the database can make. */
export function invalidField(
  field: string,
  message: string,
  source: "body" | "query" | "header" = "body",
): ApiError {
  return new ApiError("invalid_request", "Invalid request", {
    details: {
      [source]: { formErrors: [], fieldErrors: { [field]: [message] } },
    },
  });
}

/**
 * `invalidField` plus structured `details` beside the field error (a `code` a client can read instead of the message,
 * and what else it needs), for a refusal that the client may act on.
 */
export function invalidFieldWith(
  field: string,
  message: string,
  extra: Record<string, unknown>,
  source: "body" | "query" = "body",
): ApiError {
  const base = invalidField(field, message, source);
  return new ApiError("invalid_request", base.message, {
    details: { ...(base.details as object), ...extra },
  });
}

export function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Error &&
    ((err as { code?: unknown }).code === "SQLITE_CONSTRAINT_UNIQUE" ||
      /UNIQUE constraint failed/i.test(err.message))
  );
}
