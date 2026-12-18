import { addMonths, isValidDate } from "#lib/dates.ts";
import { formatDay } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";

export type DeadlineMode = "auto" | "manual" | "none";

export type DefectMoreInput = {
  locationDetail: string;
  discoveredOn: string;
  today: string;
  contactId: string;
  mode: DeadlineMode;
  deadlineDate: string;
  /** The household's handover date; without one there is no automatic deadline. */
  handoverDate: string | null;
  deadlineMonths: number;
};

const MORE_FIELDS = new Set([
  "locationDetail",
  "discoveredOn",
  "responsibleContactId",
  "deadlineDate",
  "deadlineSource",
]);

/** What a new defect starts with: the deadline of the handover where there is one, else none. */
export function defaultDeadlineMode(handoverDate: string | null): DeadlineMode {
  return handoverDate ? "auto" : "none";
}

/** How many of the fields in "Weitere Angaben" hold something other than what a new defect starts with. */
export function defectMoreFilled(input: DefectMoreInput): number {
  return [
    input.locationDetail.trim() !== "",
    input.discoveredOn !== "" && input.discoveredOn !== input.today,
    input.contactId !== "",
    input.mode !== defaultDeadlineMode(input.handoverDate),
  ].filter(Boolean).length;
}

/**
 * The line under "Weitere Angaben" for the deadline, which decides whether there is a reminder: "Frist 12.03.2027, aus dem
 * Übergabedatum", "Frist 12.03.2027" for a date typed in, "Keine Frist, keine Erinnerung".
 */
export function defectMoreSummary(input: DefectMoreInput): string {
  if (input.mode === "auto" && input.handoverDate) {
    return m.defect_more_summary_auto({
      date: formatDay(addMonths(input.handoverDate, input.deadlineMonths)),
    });
  }
  if (input.mode === "manual") {
    return isValidDate(input.deadlineDate)
      ? m.defect_more_summary_date({ date: formatDay(input.deadlineDate) })
      : "";
  }
  return m.defect_more_summary_none();
}

/** A field inside the section has an error (also one the server reports): the section opens. */
export function defectMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([key, message]) => Boolean(message) && MORE_FIELDS.has(key),
  );
}
