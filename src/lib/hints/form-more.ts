import { m } from "#lib/paraglide/messages.js";

export type HintMoreInput = {
  pinned: boolean;
  guestVisible: boolean;
  entityId: string;
  fromState: string;
  toState: string;
  delayMinutes: number | undefined;
  /** Who is notified when the reaction fires: everyone, the people responsible, or a chosen list. */
  notify: "all" | "assignee" | "custom";
};

const MORE_FIELDS = new Set([
  "pinned",
  "guestVisible",
  "reaction",
  "entityId",
  "fromState",
  "toState",
  "delayMinutes",
  "notify",
]);

/** True when any of the fields of the reaction holds something: the form then sends a reaction. */
export function hasReaction(input: HintMoreInput): boolean {
  return (
    input.entityId.trim() !== "" ||
    input.fromState.trim() !== "" ||
    input.toState.trim() !== "" ||
    input.delayMinutes !== undefined
  );
}

/** How many of the fields in "Weitere Angaben" hold something other than their default: the two switches and the reaction (one). */
export function hintMoreFilled(input: HintMoreInput): number {
  return [input.pinned, input.guestVisible, hasReaction(input)].filter(Boolean)
    .length;
}

/** What the reaction does, in one line, once it is complete: the default inside the section that changes what the hint does. */
export function hintMoreSummary(input: HintMoreInput): string {
  const entity = input.entityId.trim();
  const to = input.toState.trim();
  if (!entity || !to) return "";
  const who =
    input.notify === "custom"
      ? m.hint_reaction_notify_custom()
      : input.notify === "assignee"
        ? m.hint_reaction_notify_assignee()
        : m.hint_reaction_notify_all();
  return m.hint_reaction_summary({ entity, to, who });
}

/** A field inside the section has an error (also one the server reports): the section opens. */
export function hintMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([key, message]) => Boolean(message) && MORE_FIELDS.has(key),
  );
}
