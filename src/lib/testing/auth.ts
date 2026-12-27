import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { TokenKind, UserLocale, UserRole } from "#lib/api/enums.ts";
import { MOBILE_TOKEN_SCOPES, type Scope } from "#lib/api/scopes.ts";
import { apiTokens, getDB, sessions, users } from "./db.ts";

export const TEST_PASSWORD = "correct-horse-battery";

const DAY = 24 * 60 * 60 * 1000;

let counter = 0;
const hashes = new Map<string, Promise<string>>();

export interface TestUser {
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
  locale: UserLocale;
  password: string;
}

/** How the server stores the secret of a session or a token. */
export const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

const secret = () => randomBytes(32).toString("base64url");

/** Creates a real user row. Usernames are unique per call unless given. */
export async function createTestUser(
  opts: {
    username?: string;
    role?: UserRole;
    password?: string;
    displayName?: string | null;
    locale?: UserLocale;
  } = {},
): Promise<TestUser> {
  const password = opts.password ?? TEST_PASSWORD;
  // Once per process and password, so that creating many users stays fast.
  let hash = hashes.get(password);
  if (!hash) {
    hash = Bun.password.hash(password, { algorithm: "argon2id" });
    hashes.set(password, hash);
  }
  const { id, username, displayName, role, locale } = getDB()
    .insert(users)
    .values({
      username: opts.username ?? `user${++counter}`,
      passwordHash: await hash,
      role: opts.role ?? "member",
      displayName: opts.displayName ?? null,
      locale: opts.locale ?? "de",
    })
    .returning()
    .get();
  return { id, username, displayName, role, locale, password };
}

/** A logged-in browser stand-in: real session row plus its token. */
export function loginTestUser(user: { id: string }) {
  const token = secret();
  const session = {
    id: hashToken(token),
    expiresAt: new Date(Date.now() + 30 * DAY),
  };
  getDB()
    .insert(sessions)
    .values({ ...session, userId: user.id, createdAt: new Date() })
    .run();
  return { token, session };
}

const live = (expiresAt: Date | null) =>
  expiresAt === null || expiresAt.getTime() > Date.now();

/** Who a session token signs in; null when it does not any more. */
export function validateSessionToken(token: string) {
  const row = getDB()
    .select()
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, hashToken(token)))
    .get();
  return row && live(row.sessions.expiresAt)
    ? { user: row.users, session: row.sessions }
    : null;
}

/** Whom an API token belongs to; null when it is not valid any more. */
export function verifyToken(token: string) {
  const row = getDB()
    .select()
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashToken(token)))
    .get();
  return row && !row.api_tokens.revokedAt && live(row.api_tokens.expiresAt)
    ? { user: row.users, token: row.api_tokens }
    : null;
}

/** A bearer token for the user; the plaintext is in `token`. Defaults to a mobile token with the device scopes. */
export function createTestToken(
  user: { id: string },
  opts: {
    kind?: TokenKind;
    scopes?: readonly Scope[];
    name?: string;
    expiresAt?: Date | null;
  } = {},
) {
  const token = `hw_${secret()}`;
  const record = getDB()
    .insert(apiTokens)
    .values({
      userId: user.id,
      kind: opts.kind ?? "mobile",
      name: opts.name ?? "test token",
      tokenHash: hashToken(token),
      prefix: token.slice(0, 8),
      scopes: [...(opts.scopes ?? MOBILE_TOKEN_SCOPES)],
      expiresAt: opts.expiresAt ?? null,
    })
    .returning()
    .get();
  return { token, record };
}

export function setUserRole(userId: string, role: UserRole): void {
  getDB().update(users).set({ role }).where(eq(users.id, userId)).run();
}
