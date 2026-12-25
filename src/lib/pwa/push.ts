import { addDays, todayIn } from "#lib/dates.ts";

/**
 * What the service worker does with a push message (`src/service-worker/index.ts` only wires it to the events).
 *
 * The message is a "declarative" one (W3C Push API, `web_push: 8030`): Safari shows it and opens `navigate` by itself, without
 * the worker. Every other browser hands it to the worker, which shows the same and adds the two buttons for a task.
 */
export interface PushMessage {
  web_push: 8030;
  notification: {
    title: string;
    body: string;
    lang: string;
    /** A newer message with the same tag replaces the older one. */
    tag: string;
    /** Absolute, for Safari. */
    navigate: string;
    data: PushData;
  };
}

export interface PushData {
  /** Where a tap leads, a path of the app. */
  path: string;
  /** Set for a reminder about one occurrence of a task. */
  task?: {
    id: string;
    occurrenceKey: string | null;
    notificationId: string;
    timeZone: string;
    doneLabel: string;
    tomorrowLabel: string;
  };
}

export const ACTION_DONE = "done";
export const ACTION_TOMORROW = "tomorrow";

const ICON = "/icons/icon-192.png";

type ShownNotification = {
  title: string;
  options: NotificationOptions & {
    renotify?: boolean;
    actions?: { action: string; title: string }[];
  };
};

/** The notification to show for a message. A push must always show one, so an unreadable message gets a bare one. */
export function shownNotification(text: string | undefined): ShownNotification {
  const message = parse(text);
  if (!message) {
    return {
      title: "hauswart",
      options: { icon: ICON, data: { path: "/" } satisfies PushData },
    };
  }
  const { title, body, lang, tag, data } = message.notification;
  return {
    title,
    options: {
      body,
      lang,
      tag,
      renotify: true,
      icon: ICON,
      data,
      ...(data.task
        ? {
            actions: [
              { action: ACTION_DONE, title: data.task.doneLabel },
              { action: ACTION_TOMORROW, title: data.task.tomorrowLabel },
            ],
          }
        : {}),
    },
  };
}

function parse(text: string | undefined): PushMessage | null {
  if (!text) return null;
  try {
    const message = JSON.parse(text) as Partial<PushMessage>;
    return message.notification?.data ? (message as PushMessage) : null;
  } catch (err) {
    console.error("push message is not readable", err);
    return null;
  }
}

/** The API request a button stands for, or null for a tap on the notification itself (and a button without a task). */
export function buttonRequest(
  action: string,
  data: PushData,
  now: number,
): { path: string; body: Record<string, unknown> } | null {
  const { task } = data;
  if (!task) return null;
  const base = `/api/v1/tasks/${encodeURIComponent(task.id)}`;
  if (action === ACTION_DONE) {
    return {
      path: `${base}/complete`,
      body: {
        source: "notification",
        idempotencyKey: `push:${task.notificationId}`,
        ...(task.occurrenceKey ? { occurrenceKey: task.occurrenceKey } : {}),
      },
    };
  }
  if (action === ACTION_TOMORROW) {
    return {
      path: `${base}/snooze`,
      body: { until: addDays(todayIn(task.timeZone, now), 1) },
    };
  }
  return null;
}
