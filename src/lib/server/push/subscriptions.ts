import { and, desc, eq, inArray, ne, or } from "drizzle-orm";
import type { PushDeviceRequest } from "#lib/api/schemas/push.ts";
import { pushSubscriptions } from "#lib/server/db.ts";
import {
  invalidField,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { areUsableKeys } from "./crypto";

type Db = Pick<ServiceContext, "db">;

export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

/** Per person; the one renewed longest ago makes room for a new one. */
export const MAX_PUSH_DEVICES = 20;

/** Who subscribes: the person, the session of their browser and the address it reaches the app at. */
export interface PushCaller {
  userId: string;
  sessionId: string;
  origin: string;
}

const own = (userId: string, id: string) =>
  and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.userId, userId));

/** The person's devices, the last added first. */
export function listPushDevices(
  ctx: Db,
  userId: string,
): PushSubscriptionRow[] {
  return ctx.db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.createdAt), pushSubscriptions.id)
    .all();
}

export function getPushDevice(
  ctx: Db,
  userId: string,
  id: string,
): PushSubscriptionRow {
  const row = ctx.db
    .select()
    .from(pushSubscriptions)
    .where(own(userId, id))
    .get();
  if (!row) throw notFound("Device");
  return row;
}

function valuesOf(caller: PushCaller, input: PushDeviceRequest) {
  if (!areUsableKeys(input.keys)) {
    throw invalidField("keys", "These are not the keys of a push subscription");
  }
  return {
    ...caller,
    endpoint: input.endpoint,
    p256dh: input.keys.p256dh,
    auth: input.keys.auth,
    label: input.label,
  };
}

/**
 * Switches push on for a browser. A browser has one address, so the row of whoever used it before (somebody else, or the
 * person in an earlier session) is replaced.
 */
export function addPushDevice(
  ctx: Db,
  caller: PushCaller,
  input: PushDeviceRequest,
): PushSubscriptionRow {
  const values = valuesOf(caller, input);
  return ctx.db.transaction((tx) => {
    const spare = tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, caller.userId))
      .orderBy(desc(pushSubscriptions.updatedAt))
      .all()
      .slice(MAX_PUSH_DEVICES - 1)
      .map((row) => row.id);
    tx.delete(pushSubscriptions)
      .where(
        or(
          eq(pushSubscriptions.endpoint, values.endpoint),
          inArray(pushSubscriptions.id, spare),
        ),
      )
      .run();
    return tx.insert(pushSubscriptions).values(values).returning().get();
  });
}

/**
 * What an open app sends now and then for its own browser: the address changes, and so does the session after a new login.
 * 404 once the device was removed or signed out, so that one is not switched on again behind the person's back.
 */
export function renewPushDevice(
  ctx: Db,
  caller: PushCaller,
  id: string,
  input: PushDeviceRequest,
): PushSubscriptionRow {
  getPushDevice(ctx, caller.userId, id);
  const values = valuesOf(caller, input);
  return ctx.db.transaction((tx) => {
    tx.delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.endpoint, values.endpoint),
          ne(pushSubscriptions.id, id),
        ),
      )
      .run();
    return tx
      .update(pushSubscriptions)
      .set(values)
      .where(eq(pushSubscriptions.id, id))
      .returning()
      .get();
  });
}

export function removePushDevice(ctx: Db, userId: string, id: string): void {
  getPushDevice(ctx, userId, id);
  ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id)).run();
}
