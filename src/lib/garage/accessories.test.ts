import { afterEach, describe, expect, it } from "vitest";
import {
  getLocale as baseGetLocale,
  overwriteGetLocale,
} from "#lib/paraglide/runtime.js";
import {
  candidateDetail,
  linkCandidates,
  listedAccessories,
  vehicleChoices,
} from "./accessories";

afterEach(() => overwriteGetLocale(baseGetLocale));

const archivedAt = "2026-01-01T00:00:00.000Z";

type Candidate = Parameters<typeof linkCandidates>[0][number];

const asset = (over: Partial<Candidate> & { name: string }): Candidate => ({
  kind: "device",
  archivedAt: null,
  parentAssetId: null,
  ...over,
});

describe("listedAccessories", () => {
  const all = [
    { name: "Roof box", archivedAt: null },
    { name: "Carrier", archivedAt },
    { name: "Child seat", archivedAt: null },
  ];

  it("lists the accessories that are not archived, by name", () => {
    expect(listedAccessories(all, false).map((a) => a.name)).toEqual([
      "Child seat",
      "Roof box",
    ]);
  });

  it("lists the archived ones too when asked, so the panel can still unlink them", () => {
    expect(listedAccessories(all, true).map((a) => a.name)).toEqual([
      "Carrier",
      "Child seat",
      "Roof box",
    ]);
  });

  it("leaves the list it was given alone", () => {
    const before = all.map((a) => a.name);
    listedAccessories(all, true);
    expect(all.map((a) => a.name)).toEqual(before);
  });
});

describe("linkCandidates", () => {
  it("offers what is not a vehicle, not archived and not linked to this car yet", () => {
    const candidates = linkCandidates(
      [
        asset({ name: "Vacuum" }),
        asset({ name: "Car", kind: "vehicle" }),
        asset({ name: "Old lamp", archivedAt }),
        asset({ name: "Roof box", parentAssetId: "car-1" }),
        asset({ name: "Fern", kind: "plant" }),
      ],
      "car-1",
    );
    expect(candidates.map((a) => a.name)).toEqual(["Fern", "Vacuum"]);
  });

  it("offers an accessory of another car too: choosing it moves it", () => {
    const candidates = linkCandidates(
      [asset({ name: "Child seat", parentAssetId: "car-2" })],
      "car-1",
    );
    expect(candidates.map((a) => a.name)).toEqual(["Child seat"]);
  });

  it("is empty for a household with nothing to link", () => {
    expect(linkCandidates([], "car-1")).toEqual([]);
    expect(
      linkCandidates([asset({ name: "Car", kind: "vehicle" })], "car-1"),
    ).toEqual([]);
  });
});

describe("candidateDetail", () => {
  const detail = (over: Parameters<typeof candidateDetail>[0]) =>
    candidateDetail(over);
  const plain = {
    kind: "device",
    manufacturer: null,
    model: null,
    parentAssetId: null,
    parentAssetName: null,
  } as const;

  it("is make and model, without the kind of a plain device", () => {
    expect(detail({ ...plain, manufacturer: "Acme", model: "Box 400" })).toBe(
      "Acme Box 400",
    );
    expect(detail(plain)).toBe("");
  });

  it("names the kind where it is not a device", () => {
    inLocale("de", () => {
      expect(detail({ ...plain, kind: "plant" })).toBe("Pflanze");
      expect(detail({ ...plain, kind: "fixture", model: "X1" })).toBe(
        "Einrichtung · X1",
      );
    });
  });

  it("names the car it belongs to now, in the language of the moment", () => {
    const linked = {
      ...plain,
      manufacturer: "Acme",
      parentAssetId: "car-2",
      parentAssetName: "Family car",
    };
    inLocale("de", () => {
      expect(detail(linked)).toBe("Acme · Gehört zu «Family car»");
    });
    inLocale("en", () => {
      expect(detail(linked)).toBe("Acme · Belongs to «Family car»");
    });
  });
});

describe("vehicleChoices", () => {
  const cars = [
    { id: "b", name: "Van", archivedAt: null },
    { id: "a", name: "Estate", archivedAt: null },
    { id: "c", name: "Old coupe", archivedAt },
  ];

  it("offers the cars that are not archived, by name", () => {
    expect(vehicleChoices(cars, null)).toEqual([
      { id: "a", name: "Estate" },
      { id: "b", name: "Van" },
    ]);
  });

  it("keeps the car the asset belongs to when it is archived, and says so", () => {
    inLocale("de", () => {
      expect(vehicleChoices(cars, { id: "c", name: "Old coupe" })).toEqual([
        { id: "a", name: "Estate" },
        { id: "c", name: "Old coupe (archiviert)" },
        { id: "b", name: "Van" },
      ]);
    });
    inLocale("en", () => {
      expect(
        vehicleChoices(cars, { id: "c", name: "Old coupe" }).map((c) => c.name),
      ).toContain("Old coupe (archived)");
    });
  });

  it("does not mark the car it belongs to when that is an active one", () => {
    expect(vehicleChoices(cars, { id: "a", name: "Estate" })).toEqual([
      { id: "a", name: "Estate" },
      { id: "b", name: "Van" },
    ]);
  });

  it("never offers the asset being edited as its own car", () => {
    expect(vehicleChoices(cars, null, "a")).toEqual([{ id: "b", name: "Van" }]);
    expect(vehicleChoices([cars[1]!], null, "a")).toEqual([]);
  });

  it("falls back to the name the asset carries when the car is not in the list", () => {
    expect(vehicleChoices([], { id: "z", name: "Gone car" })).toEqual([
      { id: "z", name: "Gone car" },
    ]);
  });

  it("is empty for a household without a car, so the form shows no picker", () => {
    expect(vehicleChoices([], null)).toEqual([]);
    expect(vehicleChoices([cars[2]!], null)).toEqual([]);
  });

  it("leaves the list it was given alone", () => {
    const before = cars.map((c) => c.id);
    vehicleChoices(cars, null);
    expect(cars.map((c) => c.id)).toEqual(before);
  });
});

function inLocale(locale: "de" | "en", check: () => void) {
  overwriteGetLocale(() => locale);
  try {
    check();
  } finally {
    overwriteGetLocale(baseGetLocale);
  }
}
