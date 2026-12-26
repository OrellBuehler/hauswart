import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, asc, count, eq } from "drizzle-orm";
import type {
  PasskeyAssertion,
  PasskeyRegistration,
} from "#lib/api/schemas/security.ts";
import { passkeys, users } from "#lib/server/db.ts";
import {
  conflict,
  invalidField,
  isUniqueViolation,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { toSessionUser } from "#lib/server/users/users.ts";
import { confirmPassword, type PasswordConfirmation } from "./confirm-password";
import { logAuthEvent, logLoginAttempt } from "./events";
import {
  CHALLENGE_LIFETIME_MS,
  rememberChallenge,
  takeChallenge,
} from "./passkey-challenges";
import type { SessionUser } from "./types";

export const MAX_PASSKEYS = 20;

/** EdDSA, ES256, RS256: fixed, so a key never depends on what the runtime of the day can verify. */
const ALGORITHMS = [-8, -7, -257];

/** The site a passkey belongs to: the address the app is opened at. */
export interface RelyingParty {
  id: string;
  origin: string;
}

export function relyingParty(url: URL): RelyingParty {
  return { id: url.hostname, origin: url.origin };
}

const publicColumns = {
  id: passkeys.id,
  name: passkeys.name,
  backedUp: passkeys.backedUp,
  lastUsedAt: passkeys.lastUsedAt,
  createdAt: passkeys.createdAt,
};

export interface PasskeyRecord {
  id: string;
  name: string;
  backedUp: boolean;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export function listPasskeys(
  ctx: Pick<ServiceContext, "db">,
  userId: string,
): PasskeyRecord[] {
  return ctx.db
    .select(publicColumns)
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(asc(passkeys.createdAt), asc(passkeys.id))
    .all();
}

export async function passkeyCreationOptions(
  ctx: ServiceContext,
  rp: RelyingParty,
  input: PasswordConfirmation,
) {
  const user = await confirmPassword(ctx, input);
  const existing = ctx.db
    .select({ id: passkeys.credentialId, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, user.id))
    .all();
  const options = await generateRegistrationOptions({
    rpName: "hauswart",
    rpID: rp.id,
    userID: new TextEncoder().encode(user.id),
    userName: user.username,
    userDisplayName: user.displayName ?? user.username,
    timeout: CHALLENGE_LIFETIME_MS,
    excludeCredentials: existing,
    // A passkey replaces the name and the password, so the device must know both who it is for and
    // that its owner is there (fingerprint, face, PIN).
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    supportedAlgorithmIDs: ALGORITHMS,
  });
  rememberChallenge(options.challenge, user.id, ctx.now);
  return options;
}

/** Logs why the library refused an answer, by error name only: its messages quote what the browser sent. */
function logRefusal(event: string, err: unknown): void {
  console.info(
    JSON.stringify({
      event,
      name: err instanceof Error ? err.name : "NonError",
    }),
  );
}

export async function addPasskey(
  ctx: ServiceContext,
  rp: RelyingParty,
  userId: string,
  name: string,
  credential: PasskeyRegistration,
): Promise<PasskeyRecord> {
  const verified = await verifyRegistrationResponse({
    response: { ...credential, clientExtensionResults: {} },
    expectedChallenge: (challenge) => takeChallenge(challenge, userId, ctx.now),
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
    supportedAlgorithmIDs: ALGORITHMS,
  }).catch((err: unknown) => {
    logRefusal("auth.passkey_refused", err);
    return null;
  });
  if (!verified?.verified) {
    throw invalidField("credential", "The passkey could not be verified.");
  }
  const { credential: key, credentialBackedUp } = verified.registrationInfo;
  try {
    const record = ctx.db.transaction(
      (tx) => {
        const existing = tx
          .select({ n: count() })
          .from(passkeys)
          .where(eq(passkeys.userId, userId))
          .get();
        if ((existing?.n ?? 0) >= MAX_PASSKEYS) {
          throw conflict(`At most ${MAX_PASSKEYS} passkeys per person`);
        }
        return tx
          .insert(passkeys)
          .values({
            userId,
            name,
            credentialId: key.id,
            publicKey: Buffer.from(key.publicKey).toString("base64url"),
            counter: key.counter,
            transports: credential.response.transports ?? [],
            backedUp: credentialBackedUp,
          })
          .returning(publicColumns)
          .get();
      },
      { behavior: "immediate" },
    );
    logAuthEvent("passkey_added", userId);
    return record;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict("This passkey is already added");
    throw err;
  }
}

export function removePasskey(
  ctx: ServiceContext,
  userId: string,
  id: string,
): void {
  const removed = ctx.db
    .delete(passkeys)
    .where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
    .returning({ id: passkeys.id })
    .get();
  if (!removed) throw notFound("Passkey");
  logAuthEvent("passkey_removed", userId);
}

/** Names no passkeys: the browser offers those it has for this site, and the server gives nothing away. */
export async function passkeyRequestOptions(
  ctx: ServiceContext,
  rp: RelyingParty,
) {
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    timeout: CHALLENGE_LIFETIME_MS,
    userVerification: "required",
  });
  rememberChallenge(options.challenge, null, ctx.now);
  return options;
}

/**
 * Who signed in with this passkey; null when it is unknown or its signature does not hold. No second
 * step follows: the device is one factor, unlocking it (`userVerification`) the other.
 */
export async function verifyPasskey(
  ctx: ServiceContext,
  rp: RelyingParty,
  credential: PasskeyAssertion,
): Promise<SessionUser | null> {
  const row = ctx.db
    .select({ passkey: passkeys, user: users })
    .from(passkeys)
    .innerJoin(users, eq(users.id, passkeys.userId))
    .where(eq(passkeys.credentialId, credential.id))
    .get();
  if (!row) {
    logLoginAttempt("login_failed");
    return null;
  }
  const { passkey, user } = row;
  const verified = await verifyAuthenticationResponse({
    response: { ...credential, clientExtensionResults: {} },
    expectedChallenge: (challenge) => takeChallenge(challenge, null, ctx.now),
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
    credential: {
      id: passkey.credentialId,
      publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
      counter: passkey.counter,
      transports: passkey.transports,
    },
  }).catch((err: unknown) => {
    logRefusal("auth.passkey_refused", err);
    return null;
  });
  if (!verified?.verified) {
    logLoginAttempt("login_failed", user.id);
    return null;
  }
  ctx.db
    .update(passkeys)
    .set({
      counter: verified.authenticationInfo.newCounter,
      backedUp: verified.authenticationInfo.credentialBackedUp,
      lastUsedAt: new Date(ctx.now),
    })
    .where(eq(passkeys.id, passkey.id))
    .run();
  logLoginAttempt("login_succeeded", user.id);
  return toSessionUser(user);
}
