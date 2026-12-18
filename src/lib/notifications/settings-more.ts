import { m } from "#lib/paraglide/messages.js";

/** The fields of the notification settings that sit in the closed section; the switch, the targets and the stages stay outside. */
export const NOTIFY_MORE_FIELDS: ReadonlySet<string> = new Set([
  "manual",
  "quiet",
]);

/** A field inside the section has an error: the section opens. */
export function notifyMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && NOTIFY_MORE_FIELDS.has(field),
  );
}

/**
 * The header of the closed section: a service typed by hand and not yet added counts, and quiet hours count and are named, as
 * they silence what the other settings switch on.
 */
export function notifyMore(input: {
  manual: string;
  quietOn: boolean;
  quietStart: string;
  quietEnd: string;
}): { filled: number; summary: string } {
  const filled = [input.manual.trim() !== "", input.quietOn].filter(
    Boolean,
  ).length;
  return {
    filled,
    summary:
      input.quietOn && input.quietStart && input.quietEnd
        ? m.notify_more_quiet_summary({
            start: input.quietStart,
            end: input.quietEnd,
          })
        : "",
  };
}
