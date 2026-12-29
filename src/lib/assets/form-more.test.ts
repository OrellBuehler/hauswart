import { describe, expect, it } from "vitest";
import { emptyVehicleDraft } from "#lib/vehicles/form.ts";
import {
  assetMore,
  assetMoreFields,
  assetMoreInvalid,
  type AssetMoreInput,
} from "./form-more";

const input = (over: Partial<AssetMoreInput> = {}): AssetMoreInput => ({
  kind: "device",
  kindFixed: false,
  isNew: true,
  showParent: false,
  parentId: null,
  category: "",
  manufacturer: "",
  model: "",
  serialNumber: "",
  barcode: "",
  purchaseDate: "",
  installedDate: "",
  warrantyUntil: "",
  warrantyExtendedUntil: "",
  expectedLifeYears: undefined,
  replacementCost: "",
  notes: "",
  showOnEmergency: false,
  species: "",
  light: "",
  waterNotes: "",
  makePlan: true,
  seasonal: false,
  summerEveryDays: 3,
  vehicle: emptyVehicleDraft(),
  bookName: null,
  ...over,
});

describe("assetMore", () => {
  it("holds nothing in a fresh form of any kind", () => {
    for (const kind of [
      "device",
      "plant",
      "vehicle",
      "fixture",
      "other",
    ] as const) {
      expect(assetMore(input({ kind, kindFixed: kind !== "device" }))).toEqual({
        filled: 0,
        summary: "",
      });
    }
  });

  it("names a kind that is not a device, unless the entry point set it", () => {
    expect(assetMore(input({ kind: "fixture" }))).toEqual({
      filled: 1,
      summary: "Art: Einrichtung",
    });
    expect(assetMore(input({ kind: "fixture", kindFixed: true }))).toEqual({
      filled: 0,
      summary: "",
    });
  });

  it("counts what a device holds inside, not its category or room", () => {
    const more = assetMore(
      input({
        category: "Haushaltsgerät",
        manufacturer: "Muster AG",
        model: "   ",
        serialNumber: "SN-1",
        barcode: "2098765432109",
        purchaseDate: "2026-01-02",
        warrantyUntil: "2028-01-02",
        expectedLifeYears: 12,
        replacementCost: "900",
        notes: "Filter alle drei Monate",
        showOnEmergency: true,
      }),
    );
    expect(more.filled).toBe(9);
    expect(more.summary).toBe("");
  });

  it("says that a plant is watered more often in summer, for a new plan only", () => {
    const plant = input({
      kind: "plant",
      kindFixed: true,
      species: "Ficus",
      seasonal: true,
    });
    expect(assetMore(plant)).toEqual({
      filled: 2,
      summary: "Im Sommer alle 3 Tage",
    });
    expect(assetMore({ ...plant, isNew: false })).toEqual({
      filled: 1,
      summary: "",
    });
    expect(assetMore({ ...plant, makePlan: false })).toEqual({
      filled: 1,
      summary: "",
    });
  });

  it("keeps make, model and plate of a vehicle out and counts the rest", () => {
    const vehicle = {
      ...emptyVehicleDraft(),
      plate: "ZH 000000",
      vin: "VIN0000000000000A",
      fuelType: "diesel" as const,
      odometerUnit: "mi" as const,
      costBookId: "b1",
    };
    const more = assetMore(
      input({
        kind: "vehicle",
        kindFixed: true,
        manufacturer: "Muster",
        model: "Kombi",
        vehicle,
        bookName: "Haushalt",
        purchaseDate: "2024-05-01",
      }),
    );
    expect(more.filled).toBe(5);
    expect(more.summary).toBe("Tanken wird in «Haushalt» gebucht");
  });

  it("does not name a book the household default stands for", () => {
    const more = assetMore(
      input({ kind: "vehicle", kindFixed: true, bookName: "Haushalt" }),
    );
    expect(more.summary).toBe("");
  });
});

describe("assetMoreInvalid", () => {
  it("opens for an error inside and not for one outside", () => {
    expect(assetMoreInvalid("device", { kind: "nein" })).toBe(true);
    expect(assetMoreInvalid("device", { parentAssetId: "nein" })).toBe(true);
    expect(assetMoreInvalid("vehicle", { costBookId: "zu" })).toBe(true);
    expect(assetMoreInvalid("device", { expectedLifeYears: "x" })).toBe(true);
    expect(assetMoreInvalid("vehicle", { plate: "zu lang" })).toBe(false);
    expect(assetMoreInvalid("plant", { summerEveryDays: "x" })).toBe(true);
    expect(assetMoreInvalid("device", { kind: undefined })).toBe(false);
    expect(assetMoreFields("vehicle").has("manufacturer")).toBe(false);
    expect(assetMoreFields("device").has("manufacturer")).toBe(true);
  });
});
