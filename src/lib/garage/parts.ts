import type { Component } from "svelte";
import BatteryChargingIcon from "@lucide/svelte/icons/battery-charging";
import CarFrontIcon from "@lucide/svelte/icons/car-front";
import CircleDotIcon from "@lucide/svelte/icons/circle-dot";
import CogIcon from "@lucide/svelte/icons/cog";
import FilesIcon from "@lucide/svelte/icons/files";
import FuelIcon from "@lucide/svelte/icons/fuel";
import LuggageIcon from "@lucide/svelte/icons/luggage";
import type { VehicleFuelType } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";

/** The parts of a car the Garage page is navigated by; `?part=` names one. */
export const GARAGE_PARTS = [
  "overview",
  "tires",
  "service",
  "energy",
  "papers",
  "accessories",
] as const;
export type GaragePart = (typeof GARAGE_PARTS)[number];

export const DEFAULT_PART: GaragePart = "overview";

/** The part a `?part=` value names; a missing or unknown value is the overview. */
export function parsePart(value: string | null | undefined): GaragePart {
  return GARAGE_PARTS.find((part) => part === value) ?? DEFAULT_PART;
}

/** An electric vehicle has a battery, every other one (hybrids included) a tank. */
export function hasBattery(fuelType: VehicleFuelType | null | undefined) {
  return fuelType === "electric";
}

export function partLabel(
  part: GaragePart,
  fuelType: VehicleFuelType | null | undefined,
): string {
  switch (part) {
    case "overview":
      return m.garage_part_overview();
    case "tires":
      return m.garage_part_tires();
    case "service":
      return m.garage_part_service();
    case "energy":
      return hasBattery(fuelType)
        ? m.garage_part_energy_battery()
        : m.garage_part_energy_tank();
    case "papers":
      return m.garage_part_papers();
    case "accessories":
      return m.garage_part_accessories();
  }
}

export function partIcon(
  part: GaragePart,
  fuelType: VehicleFuelType | null | undefined,
): Component {
  switch (part) {
    case "overview":
      return CarFrontIcon;
    case "tires":
      return CircleDotIcon;
    case "service":
      return CogIcon;
    case "energy":
      return hasBattery(fuelType) ? BatteryChargingIcon : FuelIcon;
    case "papers":
      return FilesIcon;
    case "accessories":
      return LuggageIcon;
  }
}
