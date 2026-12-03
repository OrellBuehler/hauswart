import type { Asset } from "#lib/api/schemas/assets.ts";
import { kindLabels } from "#lib/assets/kinds.ts";
import { m } from "#lib/paraglide/messages.js";

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

/**
 * The accessories the panel lists, by name: the archived ones only when asked for (`showArchived`). An archived
 * accessory keeps its link to the car, so the panel can still unlink it.
 */
export function listedAccessories<T extends Pick<Asset, "name" | "archivedAt">>(
  accessories: readonly T[],
  showArchived: boolean,
): T[] {
  return accessories
    .filter((asset) => showArchived || asset.archivedAt === null)
    .sort(byName);
}

/**
 * What the dialog "link existing" offers for a car: the household's assets that are not vehicles, not archived and
 * not linked to this car yet. One that belongs to another car is offered too (choosing it moves it).
 */
export function linkCandidates<
  T extends Pick<Asset, "name" | "kind" | "archivedAt" | "parentAssetId">,
>(assets: readonly T[], vehicleId: string): T[] {
  return assets
    .filter(
      (asset) =>
        asset.kind !== "vehicle" &&
        asset.archivedAt === null &&
        asset.parentAssetId !== vehicleId,
    )
    .sort(byName);
}

/**
 * The second line of a candidate: what it is (the kind only where it is not a plain device), its make and model, and
 * the car it belongs to now, which choosing it would move it away from.
 */
export function candidateDetail(
  asset: Pick<
    Asset,
    "kind" | "manufacturer" | "model" | "parentAssetId" | "parentAssetName"
  >,
): string {
  return [
    asset.kind === "device" ? null : kindLabels[asset.kind](),
    [asset.manufacturer, asset.model].filter(Boolean).join(" "),
    asset.parentAssetId
      ? m.garage_accessory_belongs_to({ name: asset.parentAssetName ?? "" })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export type VehicleChoice = { id: string; name: string };

/**
 * The cars the form's "belongs to vehicle" picker offers, by name: the ones that are not archived, and the car the
 * asset belongs to now whatever its state (an archived car keeps its accessories and stays a valid parent; its name is
 * marked so the choice is not mistaken for an active car). `exceptId` is the asset being edited: it is never its own
 * parent, which matters while a vehicle is being turned into another kind.
 */
export function vehicleChoices(
  vehicles: readonly Pick<Asset, "id" | "name" | "archivedAt">[],
  current: { id: string; name: string | null } | null,
  exceptId: string | null = null,
): VehicleChoice[] {
  const choices = vehicles
    .filter(
      (vehicle) =>
        vehicle.id !== exceptId &&
        (vehicle.archivedAt === null || vehicle.id === current?.id),
    )
    .sort(byName)
    .map((vehicle) => ({
      id: vehicle.id,
      name:
        vehicle.archivedAt === null
          ? vehicle.name
          : m.asset_parent_archived_option({ name: vehicle.name }),
    }));
  if (current && !choices.some((choice) => choice.id === current.id)) {
    choices.push({
      id: current.id,
      name: current.name ?? m.asset_kind_vehicle(),
    });
  }
  return choices;
}
