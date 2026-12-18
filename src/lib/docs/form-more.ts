import type { DocSection } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import { sectionLabels } from "./sections";

export type DocMoreInput = {
  section: DocSection;
  assetId: string | null;
  roomId: string | null;
  pinned: boolean;
  guestVisible: boolean;
};

const MORE_FIELDS = new Set([
  "section",
  "assetId",
  "roomId",
  "pinned",
  "guestVisible",
]);

/** How many of the settings under the text hold something other than their default: Bereich, Gerät, Raum, Angeheftet, Für Gäste. */
export function docMoreFilled(input: DocMoreInput): number {
  return [
    input.section !== "general",
    input.assetId !== null,
    input.roomId !== null,
    input.pinned,
    input.guestVisible,
  ].filter(Boolean).length;
}

/** The line under "Weitere Angaben": where the page belongs ("Anleitungen · Waschmaschine · Küche"), then what is switched on. */
export function docMoreSummary(
  input: DocMoreInput,
  names: { asset?: string | undefined; room?: string | undefined },
): string {
  return [
    sectionLabels[input.section](),
    names.asset,
    names.room,
    input.pinned ? m.docs_pinned() : undefined,
    input.guestVisible ? m.docs_guest_visible_short() : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A setting has an error (also one the server reports): the section opens. */
export function docMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([key, message]) => Boolean(message) && MORE_FIELDS.has(key),
  );
}
