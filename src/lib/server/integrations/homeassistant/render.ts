import type { UserLocale } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import type {
  ChannelAction,
  DeliverableNotification,
} from "#lib/server/notifications/channels.ts";
import { ACTION_DONE_PREFIX } from "#lib/server/notifications/actions.ts";
import { pushPath, pushTag, pushText } from "#lib/server/notifications/text.ts";
import {
  buildActionableNotification,
  notificationActionToken,
  type InterruptionLevel,
  type NotificationPayload,
} from "./helpers";

const LEVELS: Record<string, InterruptionLevel> = {
  overdue: "time-sensitive",
  due: "active",
  due_soon: "active",
  prep: "active",
  hint: "active",
  comment: "passive",
  digest: "passive",
  info: "passive",
  receipt: "passive",
  budget: "active",
  defect: "active",
};

/** An absolute link into this app when its public address is known, otherwise the bare path. */
export function linkTo(appUrl: string | null, path: string | null): string {
  return `${appUrl ?? ""}${pushPath(path)}`;
}

/**
 * The service data for `notify.<target>`: title and text in the recipient's
 * language, a link into the app, one tag per task, and a "done" button per
 * action the core minted (`HW_DONE_<token>`, posted back to the app by the
 * smart-home system).
 */
export function renderPush(input: {
  notification: DeliverableNotification;
  locale: UserLocale;
  appUrl: string | null;
  actions: ChannelAction[];
}): NotificationPayload {
  const { notification, locale } = input;
  return buildActionableNotification({
    ...pushText(notification, locale),
    url: linkTo(input.appUrl, notification.url),
    tag: pushTag(notification),
    actions: input.actions
      .filter((a) => a.kind === "complete")
      .map((a) => ({
        action: notificationActionToken(ACTION_DONE_PREFIX, a.id),
        title: m.push_action_done({}, { locale }),
      })),
    interruptionLevel: LEVELS[notification.kind] ?? "active",
  });
}
