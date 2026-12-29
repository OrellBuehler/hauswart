import type {
  ActivityChange,
  ActivityValue,
} from "#lib/api/schemas/activity.ts";
import { formatMoney } from "#lib/format-money.ts";
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatPercent,
} from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import { getLocale } from "#lib/paraglide/runtime.js";
import { describeTrigger } from "#lib/tasks/describe.ts";
import { triggerSchema } from "#lib/tasks/engine/types.ts";
import choices from "./choices.json" with { type: "json" };
import { named } from "./labels.ts";

/** `roomId` of the API is `activity_field_room_id` in the messages. */
export function fieldLabel(field: string): string {
  const key = field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return named(`activity_field_${key}`, "activity_field_other");
}

function choiceText(entityType: string, field: string, value: string): string {
  const prefix = (choices as Record<string, string | undefined>)[
    `${entityType}.${field}`
  ];
  if (!prefix) return value;
  const text = named(`${prefix}_${value.toLowerCase()}`, "activity_type_other");
  return text;
}

function scheduleText(json: string): string {
  const trigger = triggerSchema.safeParse(JSON.parse(json));
  return trigger.success
    ? describeTrigger(trigger.data, getLocale())
    : m.activity_value_changed();
}

/** One value of a change, in words. */
export function valueText(
  entityType: string,
  change: Pick<ActivityChange, "field" | "type">,
  { value, label, currency }: ActivityValue,
  timeZone: string,
): string {
  const of = (text: string) => (label ? `${label}: ${text}` : text);
  switch (change.type) {
    case "reference":
      return label ?? m.activity_value_gone();
    case "money":
      return of(formatMoney(Number(value), currency ?? "CHF"));
    case "share":
      return of(`${formatPercent(Number(value))} %`);
    case "choice":
      return of(choiceText(entityType, change.field, value));
    case "number":
      return of(formatNumber(Number(value)));
    case "boolean":
      return value === "true" ? m.common_yes() : m.common_no();
    case "date":
      return formatDate(value);
    case "instant":
      return formatDateTime(value, { timeZone });
    case "json":
      return scheduleText(value);
    default:
      return value;
  }
}

/** Notes and pages: shown as blocks below each other instead of in the line. */
export function isLongText(
  change: Pick<ActivityChange, "type" | "before" | "after">,
): boolean {
  return (
    change.type === "text" &&
    [...change.before, ...change.after].some(
      ({ value }) => value.length > 80 || value.includes("\n"),
    )
  );
}
