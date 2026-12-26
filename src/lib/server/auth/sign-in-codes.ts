import { SIGN_IN_CODE_LIFETIME_MS } from "#lib/api/schemas/auth.ts";
import { hashToken, sessionIsLive } from "./sessions";

interface PendingCode {
  userId: string;
  sessionId: string;
  expiresAt: number;
}

/**
 * Codes that sign a phone in, by hash. In memory on purpose: they live for minutes, and a restart
 * only means showing a new one.
 */
const pending = new Map<string, PendingCode>();

/** A one-time code for the user of this browser session. It replaces the session's previous one. */
export function createSignInCode(
  userId: string,
  sessionId: string,
  now: number = Date.now(),
): { code: string; expiresAt: Date } {
  for (const [key, entry] of pending) {
    if (entry.sessionId === sessionId || entry.expiresAt <= now)
      pending.delete(key);
  }
  const code = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
    "base64url",
  );
  const expiresAt = now + SIGN_IN_CODE_LIFETIME_MS;
  pending.set(hashToken(code), { userId, sessionId, expiresAt });
  return { code, expiresAt: new Date(expiresAt) };
}

/**
 * Uses a code up and returns whose it is. Null when it is unknown, used, expired, or when the
 * browser session that showed it has ended since (sign-out, password change or reset).
 */
export function redeemSignInCode(
  code: string,
  now: number = Date.now(),
): string | null {
  const key = hashToken(code);
  const entry = pending.get(key);
  if (!entry) return null;
  pending.delete(key);
  if (entry.expiresAt <= now) return null;
  return sessionIsLive(entry.sessionId, now) ? entry.userId : null;
}

/** Drops the codes of a user whose devices are being signed out. */
export function dropSignInCodes(userId: string): void {
  for (const [key, entry] of pending) {
    if (entry.userId === userId) pending.delete(key);
  }
}
