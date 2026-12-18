import { formatPercent } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";

/** The fields of the user form that sit in the closed section; name, password and role stay outside. */
export const USER_MORE_FIELDS: ReadonlySet<string> = new Set([
  "locale",
  "ownershipBps",
]);

/** A field inside the section has an error: the section opens. */
export function userMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && USER_MORE_FIELDS.has(field),
  );
}

/** The share input as basis points; null when empty, NaN when it is no number from 0 to 100. */
export function shareToBps(input: string): number | null {
  const raw = input.trim().replace(",", ".");
  if (raw === "") return null;
  const percent = Number(raw);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return NaN;
  return Math.round(percent * 100);
}

/**
 * The header of the closed section: the language counts when it is not the one the form opened with (only a new user has one),
 * the share when something is typed; the share is also named, as it decides what the person pays of a shared cost.
 */
export function userMore(input: {
  share: string;
  locale: string;
  defaultLocale: string;
  creating: boolean;
}): { filled: number; summary: string } {
  const bps = shareToBps(input.share);
  const hasShare = bps !== null && !Number.isNaN(bps);
  const filled =
    (input.creating && input.locale !== input.defaultLocale ? 1 : 0) +
    (input.share.trim() !== "" ? 1 : 0);
  return {
    filled,
    summary: hasShare
      ? m.admin_users_more_share_summary({ percent: formatPercent(bps) })
      : "",
  };
}
