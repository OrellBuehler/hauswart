import { and, eq, lt } from "drizzle-orm";
import type { IdempotencyConflictCode } from "#lib/api/enums.ts";
import type { ApiError } from "#lib/api/errors.ts";
import { idempotencyKeys } from "#lib/server/db.ts";
import {
  conflict,
  isUniqueViolation,
  type ServiceContext,
} from "#lib/server/service.ts";

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const PENDING_TAKEOVER_MS = 60 * SECOND_MS;
export const KEY_RETENTION_MS = 90 * DAY_MS;

export interface KeyRequest {
  userId: string;
  key: string;
  operation: string;
  /** `requestDigest`: the request's content and the caller's privileges. */
  digest: string;
}

/**
 * The claim of a request that carries out the action: the row and the `updatedAt` the claim wrote (a new row's, or the one
 * that took a silent row over). It is the request's proof of ownership: `completeKey` and `releaseKey` only touch the row
 * while it still holds that `updatedAt`, so a request that was taken over cannot free or overwrite the new owner's row.
 */
export interface RunClaim {
  kind: "run";
  id: string;
  updatedAt: Date;
}

export type Claim =
  RunClaim | { kind: "replay"; status: number; body: string | null };

export function idempotencyConflict(
  code: IdempotencyConflictCode,
  message: string,
  details: Record<string, unknown> = {},
): ApiError {
  return conflict(message, { code, ...details });
}

const reused = () =>
  idempotencyConflict(
    "idempotency_key_reused",
    "The Idempotency-Key was used for another request",
  );

/** `retryAfterSeconds` (also sent as `Retry-After`, see `errorResponse` in `bind.ts`): the time left until the request is taken over. */
const inProgress = (untilTakeoverMs: number) =>
  idempotencyConflict(
    "idempotency_in_progress",
    "The request with this Idempotency-Key is still being carried out",
    { retryAfterSeconds: Math.max(1, Math.ceil(untilTakeoverMs / SECOND_MS)) },
  );

function findKey(ctx: Pick<ServiceContext, "db">, req: KeyRequest) {
  return ctx.db
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, req.userId),
        eq(idempotencyKeys.key, req.key),
      ),
    )
    .get();
}

/**
 * Decides what a request with a key does, in one synchronous step (nothing else of this process runs in between, and the
 * unique index decides between processes): carry it out (a new `pending` row, or a `pending` one that has been silent
 * for a minute and is taken over), repeat the stored answer, or refuse with a 409 (`idempotency_key_reused`: the key
 * stands for another operation, other content or a caller with other privileges, all of which the digest holds;
 * `idempotency_in_progress`: the same request is being carried out, and `retryAfterSeconds` says for how long).
 */
export function claimKey(
  ctx: Pick<ServiceContext, "db" | "now">,
  req: KeyRequest,
): Claim {
  const at = new Date(ctx.now);
  let existing = findKey(ctx, req);
  if (!existing) {
    try {
      const row = ctx.db
        .insert(idempotencyKeys)
        .values({
          userId: req.userId,
          key: req.key,
          operation: req.operation,
          requestDigest: req.digest,
          createdAt: at,
          updatedAt: at,
        })
        .returning({ id: idempotencyKeys.id })
        .get();
      return { kind: "run", id: row.id, updatedAt: at };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      existing = findKey(ctx, req);
      if (!existing) throw err;
    }
  }
  if (
    existing.operation !== req.operation ||
    existing.requestDigest !== req.digest
  ) {
    throw reused();
  }
  if (existing.state === "done") {
    return {
      kind: "replay",
      status: existing.status ?? 200,
      body: existing.response,
    };
  }
  const silentFor = ctx.now - existing.updatedAt.getTime();
  if (silentFor < PENDING_TAKEOVER_MS) {
    throw inProgress(PENDING_TAKEOVER_MS - silentFor);
  }
  const taken = ctx.db
    .update(idempotencyKeys)
    .set({ updatedAt: at })
    .where(
      and(
        eq(idempotencyKeys.id, existing.id),
        eq(idempotencyKeys.state, "pending"),
        eq(idempotencyKeys.updatedAt, existing.updatedAt),
      ),
    )
    .returning({ id: idempotencyKeys.id })
    .all();
  // Somebody else took it over between the read and the write, a moment ago.
  if (taken.length === 0) throw inProgress(PENDING_TAKEOVER_MS);
  return { kind: "run", id: existing.id, updatedAt: at };
}

/** The row while it is still the claim's: pending, and last written by the request that holds the claim. */
const ownedBy = (claim: RunClaim) =>
  and(
    eq(idempotencyKeys.id, claim.id),
    eq(idempotencyKeys.state, "pending"),
    eq(idempotencyKeys.updatedAt, claim.updatedAt),
  );

/**
 * Stores the answer of a request that was carried out, so a repeat gets it. Only the request that holds the claim can: false
 * when the row was taken over meanwhile (the taker's answer stays) or is already finished.
 */
export function completeKey(
  ctx: Pick<ServiceContext, "db" | "now">,
  claim: RunClaim,
  answer: { status: number; body: string | null },
): boolean {
  return (
    ctx.db
      .update(idempotencyKeys)
      .set({
        state: "done",
        status: answer.status,
        response: answer.body,
        updatedAt: new Date(ctx.now),
      })
      .where(ownedBy(claim))
      .returning({ id: idempotencyKeys.id })
      .all().length > 0
  );
}

/**
 * Frees the key of a request that failed, so a refused request spends none. A finished row is left alone, and so is one that
 * another request took over: it is that request's now.
 */
export function releaseKey(
  ctx: Pick<ServiceContext, "db">,
  claim: RunClaim,
): void {
  ctx.db.delete(idempotencyKeys).where(ownedBy(claim)).run();
}

/** Deletes the keys made more than 90 days ago (`KEY_RETENTION_MS`); returns how many went. */
export function pruneIdempotencyKeys(
  ctx: Pick<ServiceContext, "db" | "now">,
): number {
  return ctx.db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.createdAt, new Date(ctx.now - KEY_RETENTION_MS)))
    .returning({ id: idempotencyKeys.id })
    .all().length;
}
