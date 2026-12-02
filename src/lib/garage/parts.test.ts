import { describe, expect, it } from "vitest";
import { VEHICLE_FUEL_TYPES } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  DEFAULT_PART,
  GARAGE_PARTS,
  hasBattery,
  parsePart,
  partIcon,
  partLabel,
} from "./parts";

describe("parsePart", () => {
  it.each(GARAGE_PARTS)("knows %s", (part) => {
    expect(parsePart(part)).toBe(part);
  });

  it.each([
    ["nothing", null],
    ["nothing at all", undefined],
    ["an empty value", ""],
    ["an unknown part", "engine"],
    ["a part in capitals", "TIRES"],
    ["a part with a space", "tires "],
    ["an object key", "__proto__"],
    ["an inherited key", "constructor"],
  ])("falls back to the overview for %s", (_name, value) => {
    expect(parsePart(value)).toBe(DEFAULT_PART);
    expect(DEFAULT_PART).toBe("overview");
  });

  it("starts with the overview and offers six parts", () => {
    expect(GARAGE_PARTS[0]).toBe("overview");
    expect(GARAGE_PARTS).toHaveLength(6);
  });
});

describe("the energy part", () => {
  it("is a battery for an electric vehicle and a tank for everything else", () => {
    expect(hasBattery("electric")).toBe(true);
    expect(partLabel("energy", "electric")).toBe(
      m.garage_part_energy_battery(),
    );
    for (const fuel of VEHICLE_FUEL_TYPES.filter((f) => f !== "electric")) {
      expect(hasBattery(fuel), fuel).toBe(false);
      expect(partLabel("energy", fuel), fuel).toBe(m.garage_part_energy_tank());
    }
  });

  it("is a tank while the fuel type is not known", () => {
    expect(partLabel("energy", null)).toBe(m.garage_part_energy_tank());
    expect(partLabel("energy", undefined)).toBe(m.garage_part_energy_tank());
  });

  it("has another icon for a battery", () => {
    expect(partIcon("energy", "electric")).not.toBe(
      partIcon("energy", "diesel"),
    );
    expect(partIcon("energy", "plugin_hybrid")).toBe(partIcon("energy", null));
  });
});

describe("every part", () => {
  it("has a label and an icon of its own", () => {
    const labels = GARAGE_PARTS.map((part) => partLabel(part, "petrol"));
    expect(new Set(labels).size).toBe(GARAGE_PARTS.length);
    for (const label of labels) expect(label.trim()).not.toBe("");
    const icons = GARAGE_PARTS.map((part) => partIcon(part, "petrol"));
    expect(new Set(icons).size).toBe(GARAGE_PARTS.length);
  });
});
