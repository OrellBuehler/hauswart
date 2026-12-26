import type { RequestEvent } from "@sveltejs/kit";
import type { endpoints } from "#lib/api/registry.ts";
import { toIso } from "#lib/api/schemas/common.ts";
import { clientKey } from "#lib/server/auth/login.ts";
import {
  addPasskey,
  listPasskeys,
  passkeyCreationOptions,
  relyingParty,
  removePasskey,
  type PasskeyRecord,
} from "#lib/server/auth/passkeys.ts";
import {
  disableTwoFactor,
  enableTwoFactor,
  renewRecoveryCodes,
  startTwoFactor,
  twoFactorStatus,
} from "#lib/server/auth/two-factor.ts";
import type { Handler } from "../bind";
import type { AuthedContext } from "../context";

const wirePasskey = (passkey: PasskeyRecord) => ({
  id: passkey.id,
  name: passkey.name,
  backedUp: passkey.backedUp,
  lastUsedAt: passkey.lastUsedAt ? toIso(passkey.lastUsedAt) : null,
  createdAt: toIso(passkey.createdAt),
});

const confirmation = (
  ctx: AuthedContext,
  body: { currentPassword: string },
  event: RequestEvent,
) => ({
  userId: ctx.user.id,
  currentPassword: body.currentPassword,
  clientKey: clientKey(event.getClientAddress),
});

export const security: Handler<typeof endpoints.meSecurity> = ({ ctx }) => {
  const { enabledAt, recoveryCodesLeft } = twoFactorStatus(ctx.db, ctx.user.id);
  return {
    twoFactor: {
      enabled: enabledAt !== null,
      enabledAt: enabledAt ? toIso(enabledAt) : null,
      recoveryCodesLeft,
    },
    passkeys: listPasskeys(ctx, ctx.user.id).map(wirePasskey),
  };
};

export const setupTwoFactor: Handler<typeof endpoints.twoFactorSetup> = ({
  ctx,
  body,
  event,
}) => startTwoFactor(ctx, confirmation(ctx, body, event));

export const enable: Handler<typeof endpoints.twoFactorEnable> = ({
  ctx,
  body,
}) => ({ recoveryCodes: enableTwoFactor(ctx, ctx.user.id, body.code) });

export const disable: Handler<typeof endpoints.twoFactorDisable> = async ({
  ctx,
  body,
  event,
}) => {
  await disableTwoFactor(ctx, confirmation(ctx, body, event));
  return null;
};

export const recoveryCodes: Handler<
  typeof endpoints.twoFactorRecoveryCodes
> = async ({ ctx, body, event }) => ({
  recoveryCodes: await renewRecoveryCodes(ctx, confirmation(ctx, body, event)),
});

export const passkeyOptions: Handler<
  typeof endpoints.passkeysOptions
> = async ({ ctx, body, event }) => ({
  options: {
    ...(await passkeyCreationOptions(
      ctx,
      relyingParty(event.url),
      confirmation(ctx, body, event),
    )),
  },
});

export const createPasskey: Handler<typeof endpoints.passkeysCreate> = async ({
  ctx,
  body,
  event,
}) =>
  wirePasskey(
    await addPasskey(
      ctx,
      relyingParty(event.url),
      ctx.user.id,
      body.name,
      body.credential,
    ),
  );

export const deletePasskey: Handler<typeof endpoints.passkeysDelete> = ({
  ctx,
  params,
}) => {
  removePasskey(ctx, ctx.user.id, params.id);
  return null;
};
