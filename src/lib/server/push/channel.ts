import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { UserLocale } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import type { PushMessage } from "#lib/pwa/push.ts";
import { householdTimeZone } from "#lib/server/config.ts";
import { getDB, pushSubscriptions } from "#lib/server/db.ts";
import { postPublic, PublicFetchError } from "#lib/server/net/public-fetch.ts";
import {
  registerNotificationChannel,
  type DeliverableNotification,
  type DeliveryOutcome,
  type DeliveryRequest,
  type NotificationChannel,
} from "#lib/server/notifications/channels.ts";
import { pushPath, pushTag, pushText } from "#lib/server/notifications/text.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { encryptPayload, vapidAuthorization } from "./crypto";
import { listPushDevices, type PushSubscriptionRow } from "./subscriptions";

export const CHANNEL_NAME = "web_push";

/** How long a push service keeps a message for a device that is off: as long as the core retries one. */
const TTL_SECONDS = 24 * 60 * 60;
/** Short, because whoever writes a comment waits for it; the core tries again later. */
const TIMEOUT_MS = 5_000;
const MAX_TEXT = 600;
/** What can wait until the device wakes up by itself. */
const UNHURRIED_KINDS = new Set(["digest", "info"]);
/** Who sends, for a push service that has a question; a browser on localhost gives no usable address. */
const PROJECT_URL = "https://github.com/OrellBuehler/hauswart";

type Ctx = Pick<ServiceContext, "db" | "now">;

const clip = (text: string) =>
  text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 1)}…`;

/** The payload for one device: links carry the address that device knows the app by. */
function messageFor(
  notification: DeliverableNotification,
  locale: UserLocale,
  request: DeliveryRequest,
): (origin: string) => PushMessage {
  const { title, message } = pushText(notification, locale);
  const url = pushPath(notification.url);
  const actionable =
    notification.taskId !== null &&
    request.actions.some((action) => action.kind === "complete");
  return (origin) => ({
    web_push: 8030,
    notification: {
      title,
      body: clip(message),
      lang: locale,
      tag: pushTag(notification),
      navigate: `${origin}${url}`,
      data: {
        url,
        ...(actionable
          ? {
              task: {
                id: notification.taskId!,
                occurrenceKey: notification.occurrenceKey ?? null,
                notificationId: notification.id,
                timeZone: householdTimeZone(),
                doneLabel: m.push_action_done({}, { locale }),
                tomorrowLabel: m.snooze_tomorrow({}, { locale }),
              },
            }
          : {}),
      },
    },
  });
}

/**
 * Sends one message to one device. A push service that no longer knows the device (404, 410) means the browser dropped the
 * subscription: the row goes and nothing is recorded.
 */
async function send(
  ctx: Ctx,
  device: PushSubscriptionRow,
  message: PushMessage,
  urgency: "normal" | "high",
): Promise<DeliveryOutcome> {
  const target = device.id;
  let status: number;
  try {
    status = await postPublic(device.endpoint, {
      headers: {
        authorization: vapidAuthorization(
          device.endpoint,
          device.origin.startsWith("https:") ? device.origin : PROJECT_URL,
          ctx.now,
        ),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(TTL_SECONDS),
        urgency,
        topic: createHash("sha256")
          .update(message.notification.tag)
          .digest("base64url")
          .slice(0, 32),
      },
      body: encryptPayload(JSON.stringify(message), device),
      timeoutMs: TIMEOUT_MS,
    });
  } catch (err) {
    if (!(err instanceof PublicFetchError)) throw err;
    return { status: "failed", target, error: err.code };
  }
  // the browser may have renewed itself with another address in the meantime
  const asked = and(
    eq(pushSubscriptions.id, device.id),
    eq(pushSubscriptions.endpoint, device.endpoint),
  );
  if (status === 404 || status === 410) {
    ctx.db.delete(pushSubscriptions).where(asked).run();
    return { status: "skipped", target, error: "gone" };
  }
  if (status < 200 || status > 299) {
    return { status: "failed", target, error: `http_${status}` };
  }
  ctx.db
    .update(pushSubscriptions)
    .set({
      lastSentAt: new Date(ctx.now),
      // `updated_at` says when the browser last renewed itself
      updatedAt: device.updatedAt,
    })
    .where(asked)
    .run();
  return { status: "sent", target };
}

/**
 * Web push: notifications for the browsers and installed web apps a person switched it on for (`push_subscriptions`). The
 * message is encrypted for the browser and goes to its push service (Apple, Google, Mozilla, Microsoft), which cannot read
 * it. Nothing has to be set up; the core decided before whether and when to push.
 */
export function createWebPushChannel(
  clock: () => number = Date.now,
): NotificationChannel {
  return {
    name: CHANNEL_NAME,
    async deliver(notification, recipient, request) {
      const ctx = { db: getDB(), now: clock() };
      const devices = listPushDevices(ctx, recipient.id).filter(
        (device) => !request.targets || request.targets.includes(device.id),
      );
      const message = messageFor(notification, recipient.locale, request);
      return Promise.all(
        devices.map((device) =>
          send(
            ctx,
            device,
            message(device.origin),
            UNHURRIED_KINDS.has(notification.kind) ? "normal" : "high",
          ),
        ),
      );
    },
  };
}

export function registerWebPush(): () => void {
  return registerNotificationChannel(createWebPushChannel());
}

/** A message to one device, at once and whatever the person's preferences say, so they see whether it arrives. */
export function sendTestPush(
  ctx: Ctx,
  device: PushSubscriptionRow,
  locale: UserLocale,
): Promise<DeliveryOutcome> {
  const url = "/settings/notifications";
  return send(
    ctx,
    device,
    {
      web_push: 8030,
      notification: {
        title: m.app_name({}, { locale }),
        body: m.push_test_body({}, { locale }),
        lang: locale,
        tag: "hw-test",
        navigate: `${device.origin}${url}`,
        data: { url },
      },
    },
    "high",
  );
}
