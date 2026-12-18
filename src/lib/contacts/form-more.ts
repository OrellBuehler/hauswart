import { m } from "#lib/paraglide/messages.js";

export type ContactMoreInput = {
  company: string;
  url: string;
  address: string;
  notes: string;
  emergency: boolean;
  guestVisible: boolean;
};

const MORE_FIELDS = new Set([
  "company",
  "url",
  "address",
  "notes",
  "emergency",
  "guestVisible",
]);

/** How many of the fields in "Weitere Angaben" hold something: Firma, Webseite, Adresse, Notizen and the two switches. */
export function contactMoreFilled(input: ContactMoreInput): number {
  return [
    input.company.trim() !== "",
    input.url.trim() !== "",
    input.address.trim() !== "",
    input.notes.trim() !== "",
    input.emergency,
    input.guestVisible,
  ].filter(Boolean).length;
}

/** What the switches inside decide, in one line: the contact is on the emergency page, and guests can see it. */
export function contactMoreSummary(input: ContactMoreInput): string {
  return [
    input.emergency ? m.contact_more_summary_emergency() : "",
    input.guestVisible ? m.contact_more_summary_guest() : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

/** A field inside the section has an error (also one the server reports): the section opens. */
export function contactMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([key, message]) => Boolean(message) && MORE_FIELDS.has(key),
  );
}
