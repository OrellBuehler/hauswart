import type { AppointmentDraft } from "./form";
import { m } from "#lib/paraglide/messages.js";

const MORE_FIELDS = new Set([
  "location",
  "notes",
  "taskId",
  "assetId",
  "contactId",
  "occurrenceKey",
]);

/** How many of the fields in "Weitere Angaben" hold something: Ort, Aufgabe, Gerät, Kontakt and Notizen. */
export function appointmentMoreFilled(
  draft: Pick<
    AppointmentDraft,
    "location" | "taskId" | "assetId" | "contactId" | "notes"
  >,
): number {
  return [
    draft.location.trim() !== "",
    draft.taskId !== null,
    draft.assetId !== null,
    draft.contactId !== null,
    draft.notes.trim() !== "",
  ].filter(Boolean).length;
}

/**
 * The default inside the section that changes what the appointment is: a task it is for ("Für die Aufgabe «Filter»"), which the
 * appointment then completes. Empty without a task or while its title is not known yet.
 */
export function appointmentMoreSummary(
  taskId: string | null,
  taskTitle: string | null | undefined,
): string {
  return taskId !== null && taskTitle
    ? m.appointment_more_summary_task({ title: taskTitle })
    : "";
}

/** A field inside the section has an error (also one the server reports): the section opens. */
export function appointmentMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([key, message]) => Boolean(message) && MORE_FIELDS.has(key),
  );
}
