import { authEvents, getDB, type AuthEventType } from "#lib/server/db.ts";

/** Records a security event. Callers pass ids only, never secrets, codes or credentials. */
export function logAuthEvent(
  type: AuthEventType,
  userId: string,
  actorId: string = userId,
): void {
  getDB().insert(authEvents).values({ type, userId, actorId }).run();
  console.info(JSON.stringify({ event: `auth.${type}`, userId, actorId }));
}

/** Logs a refused password change (wrong current password) without storing it. Never pass a password. */
export function logPasswordChangeFailed(userId: string): void {
  console.info(
    JSON.stringify({ event: "auth.password_change_failed", userId }),
  );
}

/** Logs a wrong password at the step before a change to two-step sign-in or passkeys. */
export function logPasswordConfirmFailed(userId: string): void {
  console.info(
    JSON.stringify({ event: "auth.password_confirm_failed", userId }),
  );
}

/** Logs a wrong code after the right password: somebody who is not the owner may know the password. */
export function logSecondFactorFailed(userId: string): void {
  console.info(JSON.stringify({ event: "auth.second_factor_failed", userId }));
}

/**
 * Logs a sign-in attempt without storing it: successes carry the user id, failures carry it
 * only when the user exists. Never pass a username, address or password.
 */
export function logLoginAttempt(
  outcome: "login_succeeded" | "login_failed",
  userId?: string,
): void {
  console.info(
    JSON.stringify({
      event: `auth.${outcome}`,
      ...(userId === undefined ? {} : { userId }),
    }),
  );
}
