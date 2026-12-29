import type { AssetKind } from "#lib/api/enums.ts";
import { kindLabels } from "#lib/assets/kinds.ts";
import { m } from "#lib/paraglide/messages.js";
import type { VehicleDraft } from "#lib/vehicles/form.ts";

const PLANT_MORE = ["species", "light", "waterNotes", "summerEveryDays"];
const DEVICE_MORE = [
  "manufacturer",
  "model",
  "serialNumber",
  "barcode",
  "installedDate",
];
const PURCHASE_MORE = [
  "purchaseDate",
  "warrantyUntil",
  "warrantyExtendedUntil",
  "expectedLifeYears",
  "replacementCostMinor",
];
const COMMON_MORE = ["kind", "parentAssetId", "notes"];
const VEHICLE_MORE = [
  "firstRegistration",
  "vin",
  "registrationNumber",
  "fuelType",
  "odometerUnit",
  "tireSizeSummer",
  "tireSizeWinter",
  "location",
  "costBookId",
  "category",
];

/**
 * The fields of the asset form that sit in the closed section, by what the asset is. A device asks for its name, category and
 * room; a plant for its name, room and the watering plan; a vehicle for its name, make, model and plate.
 */
export function assetMoreFields(kind: AssetKind): ReadonlySet<string> {
  if (kind === "plant") return new Set([...COMMON_MORE, ...PLANT_MORE]);
  if (kind === "vehicle") {
    return new Set([...COMMON_MORE, ...PURCHASE_MORE, ...VEHICLE_MORE]);
  }
  return new Set([...COMMON_MORE, ...DEVICE_MORE, ...PURCHASE_MORE]);
}

/** A field inside the section has an error (also one the server reports): the section opens. */
export function assetMoreInvalid(
  kind: AssetKind,
  errors: Record<string, string | undefined>,
): boolean {
  const fields = assetMoreFields(kind);
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && fields.has(field),
  );
}

export type AssetMoreInput = {
  kind: AssetKind;
  /** The entry point decided what the asset is (a new plant, a new vehicle): the kind is not asked for. */
  kindFixed: boolean;
  /** A new asset: only then a watering plan is made. */
  isNew: boolean;
  /** The picker of the vehicle an asset belongs to is offered. */
  showParent: boolean;
  parentId: string | null;
  category: string;
  manufacturer: string;
  model: string;
  serialNumber: string;
  barcode: string;
  purchaseDate: string;
  installedDate: string;
  warrantyUntil: string;
  warrantyExtendedUntil: string;
  expectedLifeYears: number | undefined;
  replacementCost: string;
  notes: string;
  showOnEmergency: boolean;
  species: string;
  light: string;
  waterNotes: string;
  makePlan: boolean;
  seasonal: boolean;
  summerEveryDays: number;
  vehicle: VehicleDraft;
  /** The name of the cost book chosen for a vehicle's fuel fills; null for the default book. */
  bookName: string | null;
};

const filled = (value: string) => value.trim() !== "";

/** The header of the closed section: how many fields inside hold something, and what changes the meaning of the entry. */
export function assetMore(input: AssetMoreInput): {
  filled: number;
  summary: string;
} {
  const plant = input.kind === "plant";
  const vehicle = input.kind === "vehicle";
  const seasonPlan = plant && input.isNew && input.makePlan && input.seasonal;
  const v = input.vehicle;
  const flags = [
    !input.kindFixed && input.kind !== "device",
    !vehicle && input.showParent && input.parentId !== null,
    vehicle && filled(input.category),
    plant && filled(input.species),
    plant && filled(input.light),
    plant && filled(input.waterNotes),
    seasonPlan,
    !plant && !vehicle && filled(input.manufacturer),
    !plant && !vehicle && filled(input.model),
    !plant && !vehicle && filled(input.serialNumber),
    !plant && !vehicle && filled(input.barcode),
    !plant && !vehicle && input.installedDate !== "",
    !plant && input.purchaseDate !== "",
    !plant && input.warrantyUntil !== "",
    !plant && input.warrantyExtendedUntil !== "",
    !plant && input.expectedLifeYears !== undefined,
    !plant && filled(input.replacementCost),
    filled(input.notes),
    input.showOnEmergency,
    vehicle && v.firstRegistration !== "",
    vehicle && filled(v.vin),
    vehicle && filled(v.registrationNumber),
    vehicle && v.fuelType !== "",
    vehicle && v.odometerUnit !== "km",
    vehicle && filled(v.tireSizeSummer),
    vehicle && filled(v.tireSizeWinter),
    vehicle && filled(v.location),
    vehicle && v.costBookId !== "",
    vehicle && filled(v.notes),
  ];
  const summary = [
    !input.kindFixed && input.kind !== "device"
      ? m.asset_more_kind_summary({ kind: kindLabels[input.kind]() })
      : null,
    seasonPlan
      ? m.asset_more_season_summary({ days: input.summerEveryDays })
      : null,
    vehicle && v.costBookId !== "" && input.bookName
      ? m.vehicle_more_book_summary({ name: input.bookName })
      : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return { filled: flags.filter(Boolean).length, summary };
}
