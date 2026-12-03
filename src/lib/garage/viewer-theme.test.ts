import { describe, expect, it } from "vitest";
import { FALLBACK_ACCENT, hslTripletToHex } from "./viewer-theme";
import { BRAND_COLOR } from "#lib/pwa/colors.ts";

describe("hslTripletToHex", () => {
  it.each([
    ["0 0% 0%", "#000000"],
    ["0 0% 100%", "#ffffff"],
    ["0 100% 50%", "#ff0000"],
    ["120 100% 50%", "#00ff00"],
    ["240 100% 50%", "#0000ff"],
    ["60 100% 50%", "#ffff00"],
    ["180 100% 50%", "#00ffff"],
    ["300 100% 50%", "#ff00ff"],
    ["0 0% 50%", "#808080"],
    ["360 100% 50%", "#ff0000"],
    ["-120 100% 50%", "#0000ff"],
    ["  170   78% 28% ", "#107f6d"],
    ["170, 78%, 28%", "#107f6d"],
    ["170deg 78% 28%", "#107f6d"],
  ])("%s -> %s", (value, hex) => {
    expect(hslTripletToHex(value)).toBe(hex);
  });

  it("gives the brand colour of the icons for the light brand token", () => {
    // app.css: `--brand: 170 78% 28%` in the light palette
    expect(hslTripletToHex("170 78% 28%")).toBe(BRAND_COLOR);
    expect(FALLBACK_ACCENT).toBe(BRAND_COLOR);
  });

  it.each(["", "red", "#107f6d", "170 78 28", "hsl(170 78% 28%)", "a b% c%"])(
    "is null for %j",
    (value) => {
      expect(hslTripletToHex(value)).toBeNull();
    },
  );
});
