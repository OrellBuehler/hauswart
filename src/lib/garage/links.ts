import { resolve } from "$app/paths";
import { DEFAULT_PART, type GaragePart } from "./parts";

/*
 * These return what `resolve()` returns (the type is inferred, not written as `string`), which is what
 * `svelte/no-navigation-without-resolve` accepts for a link or a `goto()`.
 */

/** The Garage: the list of the household's vehicles. */
export function garageListHref() {
  return resolve("garage");
}

/**
 * A vehicle's page in the Garage, on one of its parts and, with `hash`, at an element of that part's panel
 * (`fuel-log`). The overview is the default and has no parameter, so `garageHref(id)` is the plain address a
 * link or a bookmark can carry.
 */
export function garageHref(assetId: string, part?: GaragePart, hash?: string) {
  const path = `garage/${encodeURIComponent(assetId)}`;
  const query =
    part === undefined || part === DEFAULT_PART
      ? ""
      : `?${new URLSearchParams({ part })}`;
  return resolve(`${path}${query}${hash ? `#${hash}` : ""}`);
}

/**
 * The form for a new device that belongs to a vehicle (a roof box, a child seat): `/assets/new?vehicle=<id>`. The form
 * picks the vehicle as the device's vehicle and, once it is saved, returns to the accessories of that car.
 */
export function newAccessoryHref(vehicleId: string) {
  return resolve(`assets/new?${new URLSearchParams({ vehicle: vehicleId })}`);
}

/** The costs of a vehicle, every year. */
export function garageCostsHref(assetId: string) {
  return resolve(`costs?${new URLSearchParams({ asset: assetId })}`);
}

/**
 * The open notes of an asset, whatever its kind. A device has them in the card with the anchor `#notes`; the
 * old address of a vehicle forwards to its Garage page and keeps the query, so `part=service` lands on the
 * panel that holds the notes. A forward inside the app cannot carry the fragment, so `at=notes` says it again and
 * the Garage page scrolls there (`NOTES_ANCHOR`); a device ignores both parameters.
 */
export const NOTES_ANCHOR = "notes";

export function assetNotesHref(assetId: string) {
  return resolve(
    `assets/${encodeURIComponent(assetId)}?${new URLSearchParams({ part: "service", at: NOTES_ANCHOR })}#${NOTES_ANCHOR}`,
  );
}
