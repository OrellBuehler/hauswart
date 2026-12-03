import type { ViewerTheme } from "./viewer/types";

/**
 * "170 78% 28%": the hue, saturation and lightness the app's colour tokens (`--brand`, ...) are written as, to
 * `#rrggbb`, which three.js reads in every browser. null for anything else.
 */
export function hslTripletToHex(value: string): string | null {
  const match =
    /^\s*(-?\d*\.?\d+)(?:deg)?[\s,]+(\d*\.?\d+)%[\s,]+(\d*\.?\d+)%\s*$/.exec(
      value,
    );
  if (!match) return null;
  const hue = ((((Number(match[1]) % 360) + 360) % 360) / 360) * 6;
  const saturation = Math.min(1, Number(match[2]) / 100);
  const lightness = Math.min(1, Number(match[3]) / 100);
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs((hue % 2) - 1));
  const [r, g, b] = [
    [chroma, second, 0],
    [second, chroma, 0],
    [0, chroma, second],
    [0, second, chroma],
    [second, 0, chroma],
    [chroma, 0, second],
  ][Math.min(5, Math.floor(hue))]!;
  const lift = lightness - chroma / 2;
  const channel = (part: number) =>
    Math.round((part + lift) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r!)}${channel(g!)}${channel(b!)}`;
}

/** The accent used when the page defines none. */
export const FALLBACK_ACCENT = "#107f6d";

/**
 * The viewer's colours from the page's custom properties: the accent is `--brand` of the palette that applies to
 * `element` (light or dark). The background stays transparent so the stage's own colour shows through.
 */
export function readViewerTheme(element: Element): ViewerTheme {
  const brand = getComputedStyle(element).getPropertyValue("--brand");
  return {
    background: null,
    accent: hslTripletToHex(brand) ?? FALLBACK_ACCENT,
  };
}
