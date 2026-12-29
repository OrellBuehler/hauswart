import type { AssignMode, NotifyMode } from "#lib/api/enums.ts";
import { formatDate } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";

/** The fields of a trigger draft the section "Weitere Angaben" looks at: every draft of the editor fits it. */
export type TriggerMoreInput = {
  type: string;
  anchor?: string | undefined;
  startDate?: string | undefined;
  seasons?: readonly unknown[] | undefined;
  autoComplete?: readonly unknown[] | undefined;
  autoCompleteOnReset?: unknown;
  extendedUntil?: string | undefined;
  leadDays?: number | undefined;
  orEvery?: unknown;
  estimateFrom?: unknown;
  summaryMatch?: string | undefined;
};

type Errors = Record<string, string | undefined>;

const TRIGGER_MORE_FIELDS = new Set([
  "anchor",
  "startDate",
  "extendedUntil",
  "leadDays",
  "summaryMatch",
]);
const TRIGGER_MORE_PREFIXES = [
  "seasons.",
  "autoComplete.",
  "orEvery.",
  "estimateFrom.",
];
const TASK_MORE_FIELDS = new Set([
  "descriptionMd",
  "category",
  "priority",
  "effortMinutes",
  "expectedCostMinor",
  "roomId",
  "notifyMode",
  "graceDays",
  "dueSoonDays",
]);

/** True when the type has fields for "Rhythmus im Detail": everything but a one-off date and a bill the finance sync manages. */
export function triggerHasMore(trigger: { type: string }): boolean {
  return trigger.type !== "one_off" && trigger.type !== "kept_bill";
}

/** How many of the fields of "Rhythmus im Detail" hold something other than their default. */
export function triggerMoreFilled(
  trigger: TriggerMoreInput,
  today: string,
): number {
  const rules =
    (trigger.autoComplete?.length ?? 0) > 0 ||
    (trigger.type === "counter_delta" && Boolean(trigger.autoCompleteOnReset));
  const later = Boolean(trigger.startDate) && trigger.startDate! > today;
  const flags: boolean[] = (() => {
    switch (trigger.type) {
      case "interval":
        return [
          trigger.anchor === "schedule",
          later,
          (trigger.seasons?.length ?? 0) > 0,
          rules,
        ];
      case "calendar":
        return [later, rules];
      case "warranty":
        return [Boolean(trigger.extendedUntil), trigger.leadDays !== undefined];
      case "counter_delta":
        return [Boolean(trigger.orEvery), rules];
      case "state_condition":
        return [Boolean(trigger.estimateFrom), rules];
      case "ha_calendar":
        return [Boolean(trigger.summaryMatch?.trim()), rules];
      case "min_per_period":
        return [rules];
      default:
        return [];
    }
  })();
  return flags.filter(Boolean).length;
}

/**
 * The default of the first date, which changes what a new task does (it is due on that day): "Erster Termin heute",
 * "Beginn 12.01.2027" for a calendar rule. Empty for the other types and for a date in the past, which only an existing
 * task has and which says nothing about the next date.
 */
export function triggerStartSummary(
  trigger: TriggerMoreInput,
  today: string,
): string {
  const start = trigger.startDate;
  if (
    !start ||
    start < today ||
    (trigger.type !== "interval" && trigger.type !== "calendar")
  ) {
    return "";
  }
  const date =
    start === today ? m.task_more_summary_today() : formatDate(start);
  return trigger.type === "interval"
    ? m.task_more_summary_start({ date })
    : m.task_more_summary_begin({ date });
}

/**
 * An error of the trigger (its key without the `trigger.` prefix: `startDate`, `seasons.0.unit`, `orEvery.every`) belongs
 * to a field in "Rhythmus im Detail".
 */
export function triggerMoreInvalid(errors: Errors): boolean {
  return Object.entries(errors).some(
    ([key, message]) =>
      Boolean(message) &&
      (TRIGGER_MORE_FIELDS.has(key) ||
        TRIGGER_MORE_PREFIXES.some((prefix) => key.startsWith(prefix))),
  );
}

export type TaskMoreInput = {
  description: string;
  category: string;
  priority: string;
  effort: number | undefined;
  expectedCost: string;
  roomId: string;
  notifyMode: NotifyMode;
  graceDays: number | undefined;
  dueSoonDays: number | undefined;
  preparations: number;
  assignMode: AssignMode;
  trigger: TriggerMoreInput;
};

/**
 * How many of the fields in "Weitere Angaben" hold something other than their default: Beschreibung, Kategorie, Priorität,
 * Aufwand, erwartete Kosten, Raum, the rest of the rhythm, Erinnerungen an, Karenzfrist, Bald fällig ab and the preparations (one for the list).
 */
export function taskMoreFilled(input: TaskMoreInput, today: string): number {
  const own = [
    input.description.trim() !== "",
    input.category !== "maintenance",
    input.priority !== "normal",
    input.effort !== undefined,
    input.expectedCost.trim() !== "",
    input.roomId !== "",
    input.notifyMode !== "assignee",
    input.graceDays !== undefined && input.graceDays !== 0,
    input.dueSoonDays !== undefined,
    input.preparations > 0,
  ].filter(Boolean).length;
  return own + triggerMoreFilled(input.trigger, today);
}

/**
 * The defaults inside the section that change what the task does, one short line: when the first date is (a new task is due
 * on it) and, for a task nobody is responsible for, who is reminded.
 */
export function taskMoreSummary(input: TaskMoreInput, today: string): string {
  return [
    triggerStartSummary(input.trigger, today),
    input.assignMode === "none" && input.notifyMode === "assignee"
      ? m.task_more_summary_notify_all()
      : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

/** A field inside "Weitere Angaben" has an error (also one the server reports, keyed by the body field): the section opens. */
export function taskMoreInvalid(errors: Errors): boolean {
  return Object.entries(errors).some(([key, message]) => {
    if (!message) return false;
    if (TASK_MORE_FIELDS.has(key) || key.startsWith("prep.")) return true;
    return (
      key.startsWith("trigger.") &&
      triggerMoreInvalid({ [key.slice("trigger.".length)]: message })
    );
  });
}
