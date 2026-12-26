import { eq } from "drizzle-orm";
import { users } from "#lib/server/db.ts";
import { invalidField, type ServiceContext } from "#lib/server/service.ts";
import { logPasswordConfirmFailed } from "./events";
import { verifyPassword } from "./password";
import { loginRateLimiter, type LoginRateLimiter } from "./rate-limit";
import { AuthError } from "./types";

export interface PasswordConfirmation {
  userId: string;
  currentPassword: string;
  /** Client address, for the failed-attempt budget (see `clientKey`). */
  clientKey: string;
}

export interface ConfirmedUser {
  id: string;
  username: string;
  displayName: string | null;
  passwordHash: string;
}

/**
 * Checks a signed-in person's own password. A wrong one is null and counts against the same failure
 * budget as sign-in (throws `RateLimitedError` when that is spent).
 */
export async function checkOwnPassword(
  ctx: ServiceContext,
  input: PasswordConfirmation,
  limiter: LoginRateLimiter = loginRateLimiter,
): Promise<ConfirmedUser | null> {
  const row = ctx.db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.id, input.userId))
    .get();
  if (!row) throw new AuthError("user_not_found", "User not found.");

  // Reserved before any await so parallel guesses are counted immediately.
  const release = limiter.acquireOrThrow(row.username, input.clientKey);
  if (!(await verifyPassword(input.currentPassword, row.passwordHash))) {
    return null;
  }
  release();
  return row;
}

export function wrongCurrentPassword() {
  return invalidField("currentPassword", "The current password is wrong.");
}

/** The step before a change to how an account signs in: the password again, else a field error on `currentPassword`. */
export async function confirmPassword(
  ctx: ServiceContext,
  input: PasswordConfirmation,
): Promise<ConfirmedUser> {
  const user = await checkOwnPassword(ctx, input);
  if (user) return user;
  logPasswordConfirmFailed(input.userId);
  throw wrongCurrentPassword();
}
