import { m } from "#lib/paraglide/messages.js";

/** The fields of the guest link form that sit in the closed section; the label, the last day and the PIN stay outside. */
export const GUEST_MORE_FIELDS: ReadonlySet<string> = new Set([
  "from",
  "startsAt",
  "sections",
  "pageIds",
  "includeSecrets",
  "locale",
]);

/** The fields of the calendar feed form that sit in the closed section; the name and the scope stay outside. */
export const FEED_MORE_FIELDS: ReadonlySet<string> = new Set([
  "includePreparations",
  "includeDefects",
  "includeWarranties",
  "includeEstimated",
  "alarmTime",
  "alarmDaysBefore",
  "locale",
]);

function invalidIn(
  fields: ReadonlySet<string>,
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && fields.has(field),
  );
}

/** A field inside the section has an error (also one the server reports): the section opens. */
export const guestLinkMoreInvalid = (
  errors: Record<string, string | undefined>,
) => invalidIn(GUEST_MORE_FIELDS, errors);

/** A field inside the section has an error (also one the server reports): the section opens. */
export const feedMoreInvalid = (errors: Record<string, string | undefined>) =>
  invalidIn(FEED_MORE_FIELDS, errors);

const localeName = (locale: string) =>
  locale === "de" ? m.locale_name_de() : m.locale_name_en();

export type GuestLinkMoreInput = {
  from: string;
  /** The sections the link shows; a new link shows every one of `allSections`. */
  sections: readonly string[];
  allSections: readonly string[];
  /** Pages added one by one. */
  pageIds: readonly string[];
  includeSecrets: boolean;
  locale: string;
  /** The language of the interface, what a new link starts with. */
  defaultLocale: string;
};

/** The header of the closed section: how many fields hold something other than their default, and what the guest gets to see. */
export function guestLinkMore(input: GuestLinkMoreInput): {
  filled: number;
  summary: string;
} {
  const everySection =
    input.sections.length === input.allSections.length &&
    input.allSections.every((section) => input.sections.includes(section));
  const filled = [
    input.from !== "",
    !everySection,
    input.pageIds.length > 0,
    input.includeSecrets,
    input.locale !== input.defaultLocale,
  ].filter(Boolean).length;
  const parts = [
    everySection
      ? m.glinks_more_sections_all()
      : input.sections.length === 0
        ? m.glinks_more_sections_none()
        : m.glinks_more_sections({ count: input.sections.length }),
    ...(input.pageIds.length > 0
      ? [m.glinks_more_pages({ count: input.pageIds.length })]
      : []),
    input.includeSecrets
      ? m.glinks_more_secrets_on()
      : m.glinks_more_secrets_off(),
    localeName(input.locale),
  ];
  return { filled, summary: parts.join(", ") };
}

export type FeedMoreInput = {
  includePreparations: boolean;
  includeDefects: boolean;
  includeWarranties: boolean;
  includeEstimated: boolean;
  alarmOn: boolean;
  alarmTime: string;
  locale: string;
  /** The language of the interface, what a new feed starts with. */
  defaultLocale: string;
};

/** The header of the closed section: how many fields differ from their default, and what the feed carries. */
export function feedMore(input: FeedMoreInput): {
  filled: number;
  summary: string;
} {
  const filled = [
    !input.includePreparations,
    !input.includeDefects,
    !input.includeWarranties,
    input.includeEstimated,
    input.alarmOn,
    input.locale !== input.defaultLocale,
  ].filter(Boolean).length;
  const extra = [
    input.includePreparations,
    input.includeDefects,
    input.includeWarranties,
    input.includeEstimated,
  ].filter(Boolean).length;
  const parts = [
    extra === 0
      ? m.feeds_more_content_none()
      : m.feeds_more_content({ count: extra }),
    ...(input.alarmOn ? [m.feeds_more_alarm({ time: input.alarmTime })] : []),
    localeName(input.locale),
  ];
  return { filled, summary: parts.join(", ") };
}
