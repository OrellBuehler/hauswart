import type { NotificationTitleKey, UserLocale } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import type { DeliverableNotification } from "./channels";
import type { NotificationRow } from "./notifications";

type Render = (
  params: Record<string, string | number>,
  options: { locale: UserLocale },
) => string;

const INTL_LOCALE: Record<UserLocale, string> = { de: "de-CH", en: "en-GB" };
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

function localizedParams(
  params: Record<string, string | number>,
  locale: UserLocale,
): Record<string, string | number> {
  const out = { ...params };
  if (typeof out.date === "string") {
    out.date = CALENDAR_DATE.test(out.date)
      ? new Intl.DateTimeFormat(INTL_LOCALE[locale], {
          dateStyle: "medium",
          timeZone: "UTC",
        }).format(new Date(`${out.date}T00:00:00Z`))
      : "–";
  }
  return out;
}

const TITLES: Record<string, Render> = {
  prep: (p, o) => m.push_title_prep(p, o),
  due_soon: (p, o) => m.push_title_due_soon(p, o),
  due: (p, o) => m.push_title_due(p, o),
  overdue: (p, o) => m.push_title_overdue(p, o),
  digest: (p, o) => m.push_title_digest(p, o),
  hint: (p, o) => m.push_title_hint(p, o),
  comment: (p, o) => m.push_title_comment(p, o),
  info: (p, o) => m.push_title_info(p, o),
  receipt: (p, o) => m.push_title_receipt(p, o),
  budget: (p, o) => m.push_title_budget(p, o),
  defect: (p, o) => m.push_title_defect(p, o),
};

function messageText(
  titleKey: string,
  params: Record<string, string | number>,
  locale: UserLocale,
): string {
  const render = (m as unknown as Record<string, Render>)[titleKey];
  return render?.(localizedParams(params, locale), { locale }) ?? "";
}

/**
 * Title and text of a notification outside the app, in the recipient's language, rendered from the stored message key and
 * parameters. The text is empty for a message key this version does not know.
 */
export function pushText(
  notification: DeliverableNotification,
  locale: UserLocale,
): { title: string; message: string } {
  return {
    title: (TITLES[notification.kind] ?? TITLES.info)({}, { locale }),
    message: messageText(notification.titleKey, notification.params, locale),
  };
}

/** Message keys the mobile apps up to 1.3.0 have no text for. A new key belongs here too. */
const KEYS_NEWER_THAN_APPS: ReadonlySet<NotificationTitleKey> = new Set([
  "notification_defect",
]);

/**
 * The notification with its finished text under `notification_info`, which every released app can show, when its message key
 * is newer than they are.
 */
export function withTextForApps(
  row: NotificationRow,
  locale: UserLocale,
): NotificationRow {
  if (!KEYS_NEWER_THAN_APPS.has(row.titleKey)) return row;
  return {
    ...row,
    titleKey: "notification_info",
    paramsJson: { message: messageText(row.titleKey, row.paramsJson, locale) },
  };
}

/** The path a notification leads to; the start page when it has none (or an unsafe one). */
export function pushPath(path: string | null): string {
  return path && path.startsWith("/") && !path.startsWith("//") ? path : "/";
}

/** Stages of a task: they are about one occurrence of it, offer a "done" button, and the next one replaces the last. */
export const TASK_STAGES: ReadonlySet<string> = new Set([
  "prep",
  "due_soon",
  "due",
  "overdue",
]);

/** The tag that makes a newer notification about the same thing replace the old one. A comment on a task is another thing. */
export function pushTag(notification: DeliverableNotification): string {
  return notification.taskId && TASK_STAGES.has(notification.kind)
    ? `hw-task-${notification.taskId}`
    : `hw-n-${notification.id}`;
}
