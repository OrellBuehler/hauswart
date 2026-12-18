import type { TireSetDraft } from "./tire-form";

/** The fields of the tire set form that sit in the closed section; the season, the brand and the size stay outside. */
export const TIRE_MORE_FIELDS: ReadonlySet<string> = new Set([
  "model",
  "dot",
  "treadDepthMm",
  "treadMeasuredOn",
  "storageLocation",
  "storageContactId",
  "purchasedOn",
  "notes",
]);

/** A field inside the section has an error (also one the server reports): the section opens. */
export function tireMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && TIRE_MORE_FIELDS.has(field),
  );
}

/** How many fields of the closed section hold something; the first tread depth is asked only for a new set. */
export function tireMoreFilled(draft: TireSetDraft, editing: boolean): number {
  return [
    draft.model.trim() !== "",
    draft.dot.trim() !== "",
    !editing && draft.treadDepth.trim() !== "",
    draft.storageLocation.trim() !== "",
    draft.storageContactId !== null && draft.storageContactId !== "",
    draft.purchasedOn !== "",
    draft.notes.trim() !== "",
  ].filter(Boolean).length;
}
