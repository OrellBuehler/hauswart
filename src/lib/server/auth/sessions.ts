import type { Cookies } from "@sveltejs/kit";
import { and, eq, lt, ne, notExists } from "drizzle-orm";
import { SESSION_COOKIE } from "#lib/api/constants.ts";
import { getDB, pushSubscriptions, sessions, users } from "#lib/server/db.ts";
import type { SessionInfo, SessionUser } from "./types";

export { SESSION_COOKIE };
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_REFRESH_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
/** A session ends this long after login however often it is used. */
export const SESSION_MAX_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;

export function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

function generateToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64url",
  );
}

export function createSession(
  userId: string,
  now: number = Date.now(),
): { token: string; session: SessionInfo } {
  const token = generateToken();
  const id = hashToken(token);
  const expiresAt = new Date(now + SESSION_LIFETIME_MS);
  getDB()
    .insert(sessions)
    .values({ id, userId, expiresAt, createdAt: new Date(now) })
    .run();
  return { token, session: { id, expiresAt } };
}

/**
 * For deleting sessions that ran out: one whose device receives web push stays as a row (it signs nobody in any more), because
 * the subscription goes with it. Ending a session on purpose deletes both.
 */
export function receivesNoPush() {
  return notExists(
    getDB()
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.sessionId, sessions.id)),
  );
}

export interface ValidatedSession {
  user: SessionUser;
  session: SessionInfo;
  /** True when the expiry was extended and the cookie should be re-issued. */
  refreshed: boolean;
}

export function validateSessionToken(
  token: string,
  now: number = Date.now(),
): ValidatedSession | null {
  const db = getDB();
  const id = hashToken(token);
  const row = db
    .select({
      expiresAt: sessions.expiresAt,
      createdAt: sessions.createdAt,
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      role: users.role,
      locale: users.locale,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id))
    .get();
  if (!row) return null;

  const lastValid = row.createdAt.getTime() + SESSION_MAX_LIFETIME_MS;
  if (row.expiresAt.getTime() <= now || lastValid <= now) {
    db.delete(sessions)
      .where(and(eq(sessions.id, id), receivesNoPush()))
      .run();
    return null;
  }

  let expiresAt = row.expiresAt;
  let refreshed = false;
  if (expiresAt.getTime() - now < SESSION_REFRESH_THRESHOLD_MS) {
    expiresAt = new Date(Math.min(now + SESSION_LIFETIME_MS, lastValid));
    db.update(sessions).set({ expiresAt }).where(eq(sessions.id, id)).run();
    refreshed = true;
  }

  return {
    user: {
      id: row.id,
      username: row.username,
      displayName: row.displayName,
      role: row.role,
      locale: row.locale,
    },
    session: { id, expiresAt },
    refreshed,
  };
}

export function sessionIsLive(
  sessionId: string,
  now: number = Date.now(),
): boolean {
  const row = getDB()
    .select({ expiresAt: sessions.expiresAt, createdAt: sessions.createdAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .get();
  return (
    !!row &&
    row.expiresAt.getTime() > now &&
    row.createdAt.getTime() + SESSION_MAX_LIFETIME_MS > now
  );
}

export function invalidateSession(sessionId: string): void {
  getDB().delete(sessions).where(eq(sessions.id, sessionId)).run();
}

export function invalidateUserSessions(
  userId: string,
  exceptSessionId?: string,
): void {
  getDB()
    .delete(sessions)
    .where(
      exceptSessionId
        ? and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId))
        : eq(sessions.userId, userId),
    )
    .run();
}

export function purgeExpiredSessions(now: number = Date.now()): void {
  getDB()
    .delete(sessions)
    .where(and(lt(sessions.expiresAt, new Date(now)), receivesNoPush()))
    .run();
}

export function cookieSecureOverride():
  { secure: false } | Record<string, never> {
  return process.env.HAUSWART_COOKIE_SECURE === "false"
    ? { secure: false }
    : {};
}

export function setSessionCookie(
  cookies: Cookies,
  token: string,
  expiresAt: Date,
): void {
  cookies.set(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    expires: expiresAt,
    ...cookieSecureOverride(),
  });
}

/** Set-Cookie header value that clears the session cookie, for responses built outside `resolve`. */
export function clearedSessionCookieHeader(cookies: Cookies): string {
  return cookies.serialize(SESSION_COOKIE, "", {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    expires: new Date(0),
    ...cookieSecureOverride(),
  });
}

export function deleteSessionCookie(cookies: Cookies): void {
  cookies.delete(SESSION_COOKIE, {
    path: "/",
    ...cookieSecureOverride(),
  });
}
