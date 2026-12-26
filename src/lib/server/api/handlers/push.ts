import type { RequestEvent } from "@sveltejs/kit";
import type { z } from "zod";
import { ApiError } from "#lib/api/errors.ts";
import type { endpoints } from "#lib/api/registry.ts";
import { toIso } from "#lib/api/schemas/common.ts";
import type { pushDeviceSchema } from "#lib/api/schemas/push.ts";
import { sendTestPush } from "#lib/server/push/channel.ts";
import { vapidPublicKey } from "#lib/server/push/crypto.ts";
import {
  addPushDevice,
  getPushDevice,
  listPushDevices,
  removePushDevice,
  renewPushDevice,
  type PushCaller,
  type PushSubscriptionRow,
} from "#lib/server/push/subscriptions.ts";
import type { Handler } from "../bind";
import type { AuthedContext } from "../context";

const wireDevice = (
  row: PushSubscriptionRow,
): z.input<typeof pushDeviceSchema> => ({
  id: row.id,
  label: row.label,
  createdAt: toIso(row.createdAt),
  lastSentAt: row.lastSentAt ? toIso(row.lastSentAt) : null,
});

function callerOf(ctx: AuthedContext, event: RequestEvent): PushCaller {
  if (ctx.principal.auth !== "session") {
    throw new ApiError("forbidden", "This endpoint requires a browser session");
  }
  return {
    userId: ctx.user.id,
    sessionId: ctx.principal.session.id,
    origin: event.url.origin,
  };
}

export const list: Handler<typeof endpoints.pushDevicesList> = ({ ctx }) => ({
  publicKey: vapidPublicKey(),
  items: listPushDevices(ctx, ctx.user.id).map(wireDevice),
});

export const create: Handler<typeof endpoints.pushDevicesCreate> = ({
  ctx,
  body,
  event,
}) => wireDevice(addPushDevice(ctx, callerOf(ctx, event), body));

export const renew: Handler<typeof endpoints.pushDevicesRenew> = ({
  ctx,
  params,
  body,
  event,
}) => wireDevice(renewPushDevice(ctx, callerOf(ctx, event), params.id, body));

export const remove: Handler<typeof endpoints.pushDevicesDelete> = ({
  ctx,
  params,
}) => {
  removePushDevice(ctx, ctx.user.id, params.id);
  return null;
};

export const test: Handler<typeof endpoints.pushDevicesTest> = async ({
  ctx,
  params,
}) => {
  const outcome = await sendTestPush(
    ctx,
    getPushDevice(ctx, ctx.user.id, params.id),
    ctx.user.locale,
  );
  return outcome.status === "skipped"
    ? { status: "gone", error: null }
    : { status: outcome.status, error: outcome.error ?? null };
};
