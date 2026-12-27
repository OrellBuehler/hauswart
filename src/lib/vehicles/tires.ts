import type { TireSeason } from "#lib/api/enums.ts";

/**
 * Tread depth in millimetres below which a tire set should be replaced soon, per season. The legal
 * minimum is 1.6 mm; winter tires lose their grip on snow well before that, summer tires on wet roads.
 */
export const TREAD_WARNING_MM: Record<TireSeason, number> = {
  summer: 3,
  winter: 4,
  all_season: 4,
};

/** Whether the measured depth is below the limit of the season; no measurement is no warning. */
export function treadWarning(
  season: TireSeason,
  treadDepthMm: number | null | undefined,
): boolean {
  return (
    typeof treadDepthMm === "number" &&
    Number.isFinite(treadDepthMm) &&
    treadDepthMm < TREAD_WARNING_MM[season]
  );
}

/** Tires older than this many years should be looked at whatever their tread. */
export const TIRE_AGE_WARNING_YEARS = 6;

/** The DOT date code: two digits for the week (01-53), two for the year. */
const DOT_PATTERN = /^(0[1-9]|[1-4]\d|5[0-3])(\d{2})$/;

export function isValidDot(dot: string): boolean {
  return DOT_PATTERN.test(dot);
}

/** The week and the year (20xx) a DOT code such as "2423" stands for, or null if it is none. */
export function parseDot(dot: string): { week: number; year: number } | null {
  const match = DOT_PATTERN.exec(dot);
  return match
    ? { week: Number(match[1]), year: 2000 + Number(match[2]) }
    : null;
}
