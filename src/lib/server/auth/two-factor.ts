import { randomBytes } from "node:crypto";
import { and, count, eq, isNull, lt, or } from "drizzle-orm";
import type { UserLocale } from "#lib/api/enums.ts";
import { ApiError } from "#lib/api/errors.ts";
import type { SecondFactorProblem } from "#lib/api/schemas/auth.ts";
import { m } from "#lib/paraglide/messages.js";
import { decryptSecret, encryptSecret } from "#lib/server/crypto.ts";
import {
  passkeys,
  recoveryCodes,
  twoFactor,
  users,
  type DB,
} from "#lib/server/db.ts";
import {
  conflict,
  invalidField,
  type ServiceContext,
} from "#lib/server/service.ts";
import { confirmPassword, type PasswordConfirmation } from "./confirm-password";
import { logAuthEvent, logSecondFactorFailed } from "./events";
import { secondFactorRateLimiter } from "./rate-limit";
import { hashToken } from "./sessions";
import { base32, generateTotpSecret, matchTotp, totpUri } from "./totp";

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_BYTES = 10;
const TOTP_CODE = /^\d{6}$/;
const RECOVERY_CODE = /^[a-z2-7]{16}$/;

type Tx = Pick<DB, "select" | "insert" | "update" | "delete">;

export interface TwoFactorStatus {
  enabledAt: Date | null;
  recoveryCodesLeft: number;
}

function confirmedRow(db: Tx, userId: string) {
  const row = db
    .select()
    .from(twoFactor)
    .where(eq(twoFactor.userId, userId))
    .get();
  return row?.confirmedAt ? row : undefined;
}

export function twoFactorEnabled(db: Tx, userId: string): boolean {
  return confirmedRow(db, userId) !== undefined;
}

export function twoFactorStatus(db: Tx, userId: string): TwoFactorStatus {
  const left = db
    .select({ n: count() })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)))
    .get();
  return {
    enabledAt: confirmedRow(db, userId)?.confirmedAt ?? null,
    recoveryCodesLeft: left?.n ?? 0,
  };
}

/** Replaces the user's recovery codes. The plaintext is returned once and never stored. */
function newRecoveryCodes(tx: Tx, userId: string): string[] {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
    base32(randomBytes(RECOVERY_CODE_BYTES)).toLowerCase(),
  );
  tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId)).run();
  tx.insert(recoveryCodes)
    .values(codes.map((code) => ({ userId, codeHash: hashToken(code) })))
    .run();
  return codes.map((code) => code.replace(/(.{4})(?=.)/g, "$1-"));
}

/** Step 1: a new secret for the authenticator app. Nothing changes at sign-in before `enableTwoFactor`. */
export async function startTwoFactor(
  ctx: ServiceContext,
  input: PasswordConfirmation,
): Promise<{ secret: string; uri: string }> {
  const user = await confirmPassword(ctx, input);
  const secret = generateTotpSecret();
  const encrypted = encryptSecret(secret);
  const stored = ctx.db
    .insert(twoFactor)
    .values({ userId: user.id, secret: encrypted })
    .onConflictDoUpdate({
      target: twoFactor.userId,
      set: { secret: encrypted, lastUsedStep: null },
      setWhere: isNull(twoFactor.confirmedAt),
    })
    .returning({ userId: twoFactor.userId })
    .get();
  if (!stored) throw conflict("Two-step sign-in is already on");
  return { secret, uri: totpUri(secret, user.username) };
}

/** Step 2: a code proves that the app has the secret. Switches two-step sign-in on and returns the recovery codes. */
export function enableTwoFactor(
  ctx: ServiceContext,
  userId: string,
  code: string,
): string[] {
  const row = ctx.db
    .select()
    .from(twoFactor)
    .where(eq(twoFactor.userId, userId))
    .get();
  if (!row || row.confirmedAt) {
    throw conflict("Two-step sign-in is not being set up");
  }
  const step = matchTotp(
    decryptSecret(row.secret),
    code.replace(/\s/g, ""),
    ctx.now,
  );
  if (step === null) throw invalidField("code", "The code is wrong.");
  const codes = ctx.db.transaction(
    (tx) => {
      const confirmed = tx
        .update(twoFactor)
        .set({ confirmedAt: new Date(ctx.now), lastUsedStep: step })
        .where(
          and(
            eq(twoFactor.userId, userId),
            eq(twoFactor.secret, row.secret),
            isNull(twoFactor.confirmedAt),
          ),
        )
        .returning({ userId: twoFactor.userId })
        .get();
      return confirmed ? newRecoveryCodes(tx, userId) : null;
    },
    { behavior: "immediate" },
  );
  if (!codes) throw conflict("Two-step sign-in is not being set up");
  logAuthEvent("two_factor_enabled", userId);
  return codes;
}

export async function disableTwoFactor(
  ctx: ServiceContext,
  input: PasswordConfirmation,
): Promise<void> {
  const user = await confirmPassword(ctx, input);
  if (clearTwoFactor(ctx.db, user.id)) {
    logAuthEvent("two_factor_disabled", user.id);
  }
}

export async function renewRecoveryCodes(
  ctx: ServiceContext,
  input: PasswordConfirmation,
): Promise<string[]> {
  const user = await confirmPassword(ctx, input);
  const codes = ctx.db.transaction(
    (tx) =>
      twoFactorEnabled(tx, user.id) ? newRecoveryCodes(tx, user.id) : null,
    { behavior: "immediate" },
  );
  if (!codes) throw conflict("Two-step sign-in is off");
  logAuthEvent("recovery_codes_renewed", user.id);
  return codes;
}

/** Removes the secret and the recovery codes. Whether two-step sign-in was on. */
function clearTwoFactor(db: Tx, userId: string): boolean {
  const removed = db
    .delete(twoFactor)
    .where(eq(twoFactor.userId, userId))
    .returning({ confirmedAt: twoFactor.confirmedAt })
    .get();
  db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId)).run();
  return Boolean(removed?.confirmedAt);
}

/**
 * Leaves the password as the only way in: after an administrator reset it, nothing that somebody else
 * may have added to the account, or that its owner has lost, may remain.
 */
export function clearSignInMethods(tx: Tx, userId: string): void {
  clearTwoFactor(tx, userId);
  tx.delete(passkeys).where(eq(passkeys.userId, userId)).run();
}

/** The way back for the only administrator (`HAUSWART_TWO_FACTOR_RESET`): runs at start, does nothing for an account without it. */
export function resetTwoFactorOf(db: DB, username: string): void {
  const user = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username.toLowerCase()))
    .get();
  if (!user) {
    console.warn("HAUSWART_TWO_FACTOR_RESET names no existing user.");
    return;
  }
  if (clearTwoFactor(db, user.id)) logAuthEvent("two_factor_disabled", user.id);
}

function useTotpCode(ctx: ServiceContext, userId: string, code: string) {
  const row = confirmedRow(ctx.db, userId);
  if (!row) return false;
  const step = matchTotp(decryptSecret(row.secret), code, ctx.now);
  if (step === null) return false;
  // Compared in the statement, so a code that arrives twice at once is taken once.
  const used = ctx.db
    .update(twoFactor)
    .set({ lastUsedStep: step })
    .where(
      and(
        eq(twoFactor.userId, userId),
        or(isNull(twoFactor.lastUsedStep), lt(twoFactor.lastUsedStep, step)),
      ),
    )
    .returning({ userId: twoFactor.userId })
    .get();
  return used !== undefined;
}

function useRecoveryCode(ctx: ServiceContext, userId: string, code: string) {
  const used = ctx.db
    .update(recoveryCodes)
    .set({ usedAt: new Date(ctx.now) })
    .where(
      and(
        eq(recoveryCodes.userId, userId),
        eq(recoveryCodes.codeHash, hashToken(code)),
        isNull(recoveryCodes.usedAt),
      ),
    )
    .returning({ id: recoveryCodes.id })
    .get();
  if (used) logAuthEvent("recovery_code_used", userId);
  return used !== undefined;
}

/**
 * The refusal of a sign-in whose password was right. `details.code` is what clients read. The text is for
 * released apps that do not know it: they show the form error as it is, so it says what to do there.
 */
function secondFactorError(problem: SecondFactorProblem, locale: UserLocale) {
  const text =
    problem === "second_factor_required"
      ? m.auth_code_behind_password({}, { locale })
      : m.auth_code_wrong({}, { locale });
  return new ApiError("invalid_request", text, {
    details: { code: problem, body: { formErrors: [text], fieldErrors: {} } },
  });
}

/**
 * The second step after the right password: a code of the authenticator app or a recovery code. Returns when
 * it is right, or when the account has no two-step sign-in; otherwise it throws.
 */
export function requireSecondFactor(
  ctx: ServiceContext,
  user: { id: string; username: string; locale: UserLocale },
  code: string | undefined,
  ip: string,
): void {
  if (!twoFactorEnabled(ctx.db, user.id)) return;
  if (code === undefined) {
    throw secondFactorError("second_factor_required", user.locale);
  }
  const release = secondFactorRateLimiter.acquireOrThrow(user.username, ip);
  const plain = code.replace(/[\s-]/g, "").toLowerCase();
  const ok = TOTP_CODE.test(plain)
    ? useTotpCode(ctx, user.id, plain)
    : RECOVERY_CODE.test(plain) && useRecoveryCode(ctx, user.id, plain);
  if (!ok) {
    logSecondFactorFailed(user.id);
    throw secondFactorError("second_factor_invalid", user.locale);
  }
  release();
}
