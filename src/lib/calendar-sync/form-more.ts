import { m } from "#lib/paraglide/messages.js";
import { defaultDraft, type TargetDraft } from "./form";
import { remoteDeleteLabels, timedModeLabels } from "./labels";

/** The fields of the calendar target form that sit in the closed section; the calendar, the name and what goes in stay outside. */
export const TARGET_MORE_FIELDS: ReadonlySet<string> = new Set([
  "scope",
  "timedMode",
  "dueTime",
  "dueDurationMinutes",
  "alarmMinutes",
  "titlePrefix",
  "onRemoteDelete",
  "locale",
]);

/** A field inside the section has an error (also one the server reports): the section opens. */
export function targetMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && TARGET_MORE_FIELDS.has(field),
  );
}

/**
 * The header of the closed section: how many fields differ from a new target's (`level` "user" has a choice of scope, `alarms` says
 * the calendar keeps reminders), and the two defaults that change what the calendar shows: entries without a time, and what
 * happens to an entry deleted in the calendar.
 */
export function targetMore(input: {
  draft: TargetDraft;
  level: "household" | "user";
  alarms: boolean;
  locale: string;
}): { filled: number; summary: string } {
  const { draft } = input;
  const start = defaultDraft(input.locale as TargetDraft["locale"]);
  const filled = [
    input.level === "user" && draft.scope !== start.scope,
    draft.timedMode !== start.timedMode,
    draft.alarmOn && input.alarms,
    draft.titlePrefix.trim() !== "",
    draft.onRemoteDelete !== start.onRemoteDelete,
    draft.locale !== start.locale,
  ].filter(Boolean).length;
  const summary = m.caltargets_more_summary({
    timing: timedModeLabels[draft.timedMode](),
    policy: remoteDeleteLabels[draft.onRemoteDelete]().toLowerCase(),
  });
  return { filled, summary };
}
