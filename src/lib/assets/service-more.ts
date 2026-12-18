export type ServiceMoreInput = {
  kind: string;
  description: string;
  contactId: string | null;
  cost: string;
  resolvedNoteIds: readonly string[];
};

/** The fields of the service entry form that sit in the closed section; the title, the date and the odometer stay outside. */
export const SERVICE_MORE_FIELDS: ReadonlySet<string> = new Set([
  "kind",
  "descriptionMd",
  "contactId",
  "costMinor",
  "currency",
  "resolvedNoteIds",
]);

/** A field inside the section has an error (also one the server reports): the section opens. */
export function serviceMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && SERVICE_MORE_FIELDS.has(field),
  );
}

/** How many fields of the closed section hold something other than their default (the kind counts when it is not "maintenance"). */
export function serviceMoreFilled(input: ServiceMoreInput): number {
  return [
    input.kind !== "maintenance",
    input.description.trim() !== "",
    input.contactId !== null && input.contactId !== "",
    input.cost.trim() !== "",
    input.resolvedNoteIds.length > 0,
  ].filter(Boolean).length;
}
