import { resolve } from "$app/paths";
import { garageHref } from "#lib/garage/links.ts";
import { vehicleCostsQuery } from "./cost-card";

export function vehicleCostsHref(assetId: string, year: number): string {
  return `${resolve("costs")}${vehicleCostsQuery(assetId, year)}`;
}

export function newVehicleCostHref(assetId: string): string {
  return `${resolve("costs/new")}?${new URLSearchParams({ asset: assetId })}`;
}

/** The fuel log card on a vehicle's page: the energy panel of the Garage. */
export function fuelLogHref(assetId: string) {
  return garageHref(assetId, "energy", "fuel-log");
}
