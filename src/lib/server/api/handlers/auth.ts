import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestEvent } from "@sveltejs/kit";
import { ApiError } from "#lib/api/errors.ts";
import type { endpoints } from "#lib/api/registry.ts";
import { MOBILE_TOKEN_SCOPES } from "#lib/api/scopes.ts";
import { toIso } from "#lib/api/schemas/common.ts";
import { setupToken } from "#lib/server/config.ts";
import { changePassword } from "#lib/server/auth/change-password.ts";
import { logAuthEvent, logLoginAttempt } from "#lib/server/auth/events.ts";
import { setLocaleCookie } from "#lib/server/auth/locale.ts";
import {
  createSignInCode,
  redeemSignInCode,
} from "#lib/server/auth/sign-in-codes.ts";
import {
  AuthError,
  type Principal,
  type SessionUser,
} from "#lib/server/auth/types.ts";
import {
  authenticate,
  clientKey,
  issueLogin,
  verifyCredentials,
  type LoginResult,
} from "#lib/server/auth/login.ts";
import {
  passkeyRequestOptions,
  relyingParty,
  verifyPasskey,
} from "#lib/server/auth/passkeys.ts";
import {
  MOBILE_TOKEN_LIFETIME_MS,
  createToken,
  revokeToken,
} from "#lib/server/auth/tokens.ts";
import {
  createSession,
  deleteSessionCookie,
  invalidateSession,
  setSessionCookie,
} from "#lib/server/auth/sessions.ts";
import {
  countUsers,
  createFirstAdmin,
  findUserById,
  toSessionUser,
  updateProfile,
} from "#lib/server/users/users.ts";
import type { Handler } from "../bind";
import { wireUser } from "../wire";

export const setupStatus: Handler<typeof endpoints.setupStatus> = () => {
  const needsSetup = countUsers() === 0;
  return { needsSetup, tokenRequired: needsSetup && setupToken() !== null };
};

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function checkSetupToken(supplied: string | undefined): void {
  const expected = setupToken();
  if (expected === null) return;
  if (!timingSafeEqual(digest(supplied ?? ""), digest(expected))) {
    throw new ApiError("forbidden", "Invalid setup token");
  }
}

export const setup: Handler<typeof endpoints.setup> = async ({
  body,
  event,
}) => {
  if (countUsers() > 0) {
    throw new AuthError("setup_closed", "Setup has already been completed.");
  }
  checkSetupToken(body.setupToken);
  const created = await createFirstAdmin(body);
  logAuthEvent("setup_completed", created.id);
  const { token, session } = createSession(created.id);
  setSessionCookie(event.cookies, token, session.expiresAt);
  setLocaleCookie(event.cookies, created.locale);
  return { user: wireUser(created) };
};

function startSession(
  previous: Principal | null,
  event: RequestEvent,
  login: LoginResult,
) {
  // A new login replaces whatever session this browser had.
  if (previous?.auth === "session") invalidateSession(previous.session.id);
  setSessionCookie(event.cookies, login.token, login.session.expiresAt);
  setLocaleCookie(event.cookies, login.user.locale);
  return { user: wireUser(login.user) };
}

export const login: Handler<typeof endpoints.authLogin> = async ({
  ctx,
  body,
  event,
}) => {
  const result = await authenticate(
    body.username,
    body.password,
    clientKey(event.getClientAddress),
    undefined,
    ctx.now,
    body.code,
  );
  if (!result) {
    throw new ApiError("invalid_credentials", "Invalid username or password");
  }
  return startSession(ctx.principal, event, result);
};

export const passkeyOptions: Handler<
  typeof endpoints.authPasskeyOptions
> = async ({ ctx, event }) => ({
  options: { ...(await passkeyRequestOptions(ctx, relyingParty(event.url))) },
});

export const passkeyLogin: Handler<typeof endpoints.authPasskey> = async ({
  ctx,
  body,
  event,
}) => {
  const user = await verifyPasskey(
    ctx,
    relyingParty(event.url),
    body.credential,
  );
  if (!user) {
    throw new ApiError("invalid_credentials", "This passkey is not accepted");
  }
  return startSession(ctx.principal, event, issueLogin(user.id, ctx.now));
};

export const logout: Handler<typeof endpoints.authLogout> = ({
  ctx,
  event,
}) => {
  if (ctx.principal.auth === "session")
    invalidateSession(ctx.principal.session.id);
  deleteSessionCookie(event.cookies);
  return null;
};

export const me: Handler<typeof endpoints.authMe> = ({ ctx }) => ({
  user: wireUser(ctx.user),
  auth: ctx.principal.auth,
  scopes: ctx.principal.scopes,
  ...(ctx.principal.auth === "token"
    ? {
        tokenExpiresAt: ctx.principal.token.expiresAt
          ? toIso(ctx.principal.token.expiresAt)
          : null,
      }
    : {}),
});

export const updateMe: Handler<typeof endpoints.authUpdateMe> = ({
  ctx,
  body,
  event,
}) => {
  const user = updateProfile(ctx.user.id, body);
  if (body.locale) setLocaleCookie(event.cookies, body.locale);
  return { user: wireUser(user) };
};

export const changeMyPassword: Handler<
  typeof endpoints.authChangePassword
> = async ({ ctx, body, event }) => {
  // The endpoint is session-only; the check keeps the type honest and fails closed.
  if (ctx.principal.auth !== "session") {
    throw new ApiError("forbidden", "This endpoint requires a browser session");
  }
  await changePassword(ctx, {
    userId: ctx.user.id,
    currentPassword: body.currentPassword,
    newPassword: body.newPassword,
    keepSessionId: ctx.principal.session.id,
    clientKey: clientKey(event.getClientAddress),
  });
  return null;
};

function issueMobileToken(
  user: SessionUser,
  device: { deviceName: string; platform?: string },
  now: number,
) {
  const expiresAt = new Date(now + MOBILE_TOKEN_LIFETIME_MS);
  const name = device.platform
    ? `${device.deviceName} (${device.platform})`
    : device.deviceName;
  const { token } = createToken(user.id, {
    kind: "mobile",
    name,
    scopes: MOBILE_TOKEN_SCOPES,
    expiresAt,
  });
  logAuthEvent("token_created", user.id);
  return { token, expiresAt: toIso(expiresAt), user: wireUser(user) };
}

export const issueDeviceToken: Handler<typeof endpoints.authToken> = async ({
  ctx,
  body,
  event,
}) => {
  const user = await verifyCredentials(
    body.username,
    body.password,
    clientKey(event.getClientAddress),
    undefined,
    { code: body.code, now: ctx.now },
  );
  if (!user) {
    throw new ApiError("invalid_credentials", "Invalid username or password");
  }
  return issueMobileToken(user, body, ctx.now);
};

export const signInCode: Handler<typeof endpoints.authSignInCode> = ({
  ctx,
}) => {
  if (ctx.principal.auth !== "session") {
    throw new ApiError("forbidden", "This endpoint requires a browser session");
  }
  const { code, expiresAt } = createSignInCode(
    ctx.user.id,
    ctx.principal.session.id,
    ctx.now,
  );
  return { code, expiresAt: toIso(expiresAt) };
};

export const issueDeviceTokenFromCode: Handler<
  typeof endpoints.authTokenFromCode
> = ({ ctx, body }) => {
  const userId = redeemSignInCode(body.code, ctx.now);
  const row = userId ? findUserById(userId) : undefined;
  if (!row) {
    logLoginAttempt("login_failed");
    throw new ApiError(
      "invalid_credentials",
      "This code is not valid. Show a new one.",
    );
  }
  logLoginAttempt("login_succeeded", row.id);
  return issueMobileToken(toSessionUser(row), body, ctx.now);
};

export const revokeCallingToken: Handler<typeof endpoints.authRevokeToken> = ({
  ctx,
}) => {
  if (ctx.principal.auth === "token") {
    revokeToken(ctx.user.id, ctx.principal.token.id, ctx.now);
    logAuthEvent("token_revoked", ctx.user.id);
  }
  return null;
};
