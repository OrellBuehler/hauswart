import { m } from "#lib/paraglide/messages.js";
import { parseNoticeMonths, type PolicyDraft } from "./form";
import { renewalLabels } from "./labels";

/** The fields of the policy form that sit in the closed section; the title, the type, the premium, its period and the term stay outside. */
export const INSURANCE_MORE_FIELDS: ReadonlySet<string> = new Set([
  "policyNumber",
  "insurerContactId",
  "assetIds",
  "currency",
  "deductibleMinor",
  "renewal",
  "cancellationNoticeMonths",
  "assistancePhone",
  "showOnEmergency",
  "notes",
]);

/** A field inside the section has an error (also one the server reports): the section opens. */
export function insuranceMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && INSURANCE_MORE_FIELDS.has(field),
  );
}

/**
 * The header of the closed section: how many fields hold something other than their default (`currency` is the household's,
 * a renewal other than "auto" counts) and how the policy ends, "Verlängert sich automatisch, Kündigungsfrist 3 Monate".
 */
export function insuranceMore(input: {
  draft: PolicyDraft;
  currency: string;
}): { filled: number; summary: string } {
  const { draft } = input;
  const filled = [
    draft.policyNumber.trim() !== "",
    draft.insurerContactId !== null && draft.insurerContactId !== "",
    draft.assetIds.length > 0,
    draft.currency !== input.currency,
    draft.deductible.trim() !== "",
    draft.renewal !== "auto",
    draft.noticeMonths.trim() !== "",
    draft.assistancePhone.trim() !== "",
    draft.showOnEmergency,
    draft.notes.trim() !== "",
  ].filter(Boolean).length;
  const renewal = renewalLabels[draft.renewal]();
  const months = parseNoticeMonths(draft.noticeMonths);
  const summary =
    draft.renewal === "auto" && typeof months === "number"
      ? `${renewal}, ${m.insurance_more_notice_summary({ months })}`
      : renewal;
  return { filled, summary };
}
