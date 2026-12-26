import type { Task } from "#lib/api/schemas/tasks.ts";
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
  url: string;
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

/**
 * Whether the browser shows the message by itself: Safari hands the worker the notification it has read instead of the text,
 * and shows it when the worker shows nothing.
 */
export const shownByBrowser = (event: {
  data: unknown;
  notification?: unknown;
}) => !event.data && Boolean(event.notification);

/** The notification to show for a message. A push must always show one, so an unreadable message gets a bare one. */
export function shownNotification(text: string | undefined): ShownNotification {
  const message = parse(text);
  if (!message) {
    return {
      title: "hauswart",
      options: { icon: ICON, data: { url: "/" } satisfies PushData },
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

const taskUrl = (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}`;

/** The API request a button stands for, or null for a tap on the notification itself (and a button without a task). */
export function buttonRequest(
  action: string,
  data: PushData,
  now: number,
): { url: string; body: Record<string, unknown> } | null {
  const { task } = data;
  if (!task) return null;
  const base = taskUrl(task.id);
  if (action === ACTION_DONE) {
    return {
      url: `${base}/complete`,
      body: {
        source: "notification",
        idempotencyKey: `push:${task.notificationId}`,
        ...(task.occurrenceKey ? { occurrenceKey: task.occurrenceKey } : {}),
      },
    };
  }
  if (action === ACTION_TOMORROW) {
    return {
      url: `${base}/snooze`,
      body: { until: addDays(todayIn(task.timeZone, now), 1) },
    };
  }
  return null;
}

/**
 * Does what a button stands for. False when the task's page has to open instead: a tap on the notification itself, a request
 * that failed (signed out, no connection), or a reminder that is out of date. A notification can stay on the screen for days,
 * and the server records whatever occurrence it is told, so the task is looked at first.
 */
export async function pressButton(
  action: string,
  data: PushData,
  now: number,
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
  const request = buttonRequest(action, data, now);
  if (!request) return false;
  try {
    const current = await fetcher(taskUrl(data.task!.id));
    if (!current.ok) return false;
    const { state } = (await current.json()) as Pick<Task, "state">;
    if (!state || isOutOfDate(action, data.task!.occurrenceKey, state)) {
      return false;
    }
    const res = await fetcher(request.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request.body),
    });
    return res.ok;
  } catch (err) {
    console.warn("notification button failed", err);
    return false;
  }
}

/** A task that does not come again keeps its occurrence when it is settled; only the reasons say so. */
const isOutOfDate = (
  action: string,
  occurrenceKey: string | null,
  state: NonNullable<Task["state"]>,
) =>
  state.occurrenceKey !== occurrenceKey ||
  state.reasons.some((r) => r === "completed" || r === "skipped") ||
  (action === ACTION_TOMORROW && state.status === "snoozed");
