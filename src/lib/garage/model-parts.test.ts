import { describe, expect, it } from "vitest";
import { emptyVehicleModelParts } from "#lib/api/schemas/vehicle-models.ts";
import { GARAGE_PARTS } from "./parts";
import {
  applyGuess,
  assignedCount,
  assignNode,
  guessPart,
  guessParts,
  menuPartHasNodes,
  menuPartOf,
  menuPartsWithNodes,
  modelPartFor,
  partCounts,
  partOfNode,
  samePartMap,
  sanitizeParts,
  unassignedNodes,
  type VehicleModelParts,
} from "./model-parts";

const parts = (
  partial: Partial<VehicleModelParts> = {},
): VehicleModelParts => ({
  ...emptyVehicleModelParts(),
  ...partial,
});

describe("the menu and the parts of the model", () => {
  it("maps every row of the menu, the overview to none", () => {
    expect(
      Object.fromEntries(
        GARAGE_PARTS.map((part) => [part, modelPartFor(part)]),
      ),
    ).toEqual({
      overview: null,
      tires: "wheels",
      service: "engine",
      energy: "energy",
      papers: "body",
      accessories: "accessories",
    });
  });

  it("maps a part of the model back to its row", () => {
    expect(menuPartOf("wheels")).toBe("tires");
    expect(menuPartOf("engine")).toBe("service");
    expect(menuPartOf("energy")).toBe("energy");
    expect(menuPartOf("body")).toBe("papers");
    expect(menuPartOf("accessories")).toBe("accessories");
  });

  it("says which rows have nodes", () => {
    const map = parts({ wheels: ["Wheel_FL"], accessories: ["Roof_Box"] });
    expect(menuPartHasNodes(map, "tires")).toBe(true);
    expect(menuPartHasNodes(map, "service")).toBe(false);
    expect(menuPartHasNodes(map, "overview")).toBe(false);
    expect(menuPartsWithNodes(map)).toEqual(["tires", "accessories"]);
    expect(menuPartsWithNodes(parts())).toEqual([]);
    expect(menuPartsWithNodes(null)).toEqual([]);
    expect(menuPartHasNodes(undefined, "tires")).toBe(false);
  });
});

describe("guessPart", () => {
  const cases: [name: string, part: ReturnType<typeof guessPart>][] = [
    // wheels
    ["Wheel_FL", "wheels"],
    ["wheel.001", "wheels"],
    ["RearWheelLeft", "wheels"],
    ["WheelFR", "wheels"],
    ["FL_Wheel", "wheels"],
    ["Wheels", "wheels"],
    ["Front Left Tire", "wheels"],
    ["tyre_rr", "wheels"],
    ["Tires", "wheels"],
    ["Rim_FL", "wheels"],
    ["FrontRim", "wheels"],
    ["Rad_VL", "wheels"],
    ["Reifen_HR", "wheels"],
    ["Felge", "wheels"],
    ["Felgen", "wheels"],
    ["Alufelge_vorn", "wheels"],
    ["Vorderrad", "wheels"],
    ["Winterreifen", "wheels"],
    // engine
    ["Engine", "engine"],
    ["Engine_Block", "engine"],
    ["Motor", "engine"],
    ["Elektromotor", "engine"],
    ["Hood", "engine"],
    ["Bonnet_Front", "engine"],
    ["Motorhaube", "engine"],
    ["Haube", "engine"],
    // energy
    ["Fuel_Tank", "energy"],
    ["Tank", "energy"],
    ["Benzintank", "energy"],
    ["Battery", "energy"],
    ["Battery_Pack.002", "energy"],
    ["Akku", "energy"],
    ["Batterie", "energy"],
    ["ChargePort", "energy"],
    ["Charging_Port", "energy"],
    ["Charger", "energy"],
    ["Lade_Buchse", "energy"],
    ["Fuel_Door", "energy"],
    // accessories
    ["Roof_Box", "accessories"],
    ["RoofBox", "accessories"],
    ["roofbox_01", "accessories"],
    ["Dachbox", "accessories"],
    ["Roof Rack", "accessories"],
    ["Bike_Carrier", "accessories"],
    ["Dachträger", "accessories"],
    ["Dachtraeger", "accessories"],
    ["Fahrradträger", "accessories"],
    ["Hitch", "accessories"],
    ["Towing_Hitch", "accessories"],
    ["Anhängerkupplung", "accessories"],
    ["Kupplung", "accessories"],
    ["Wheel_Carrier", "accessories"],
    // body
    ["Body", "body"],
    ["Car_Body_Paint", "body"],
    ["Karosserie", "body"],
    ["Chassis", "body"],
    ["Door_FL", "body"],
    ["DoorHandle", "body"],
    ["Doors", "body"],
    ["Tür_links", "body"],
    ["Fahrertür", "body"],
    ["Tuer", "body"],
    ["Engine_Hood", "engine"],
    // nothing
    ["Wheelbase", null],
    ["wheelbase_guide", null],
    ["Radiator", null],
    ["Radio", null],
    ["Radar", null],
    ["Trim", null],
    ["Primary", null],
    ["Boxer", null],
    ["Box", null],
    ["Bodyguard", null],
    ["Tankstelle", null],
    ["Doorway", null],
    ["Laderaum", null],
    ["Steering_Wheel", null],
    ["Glass", null],
    ["Mirror_L", null],
    ["Seat", null],
    ["", null],
    ["_.001", null],
  ];

  it.each(cases)("%s -> %s", (name, part) => {
    expect(guessPart(name)).toBe(part);
  });

  it("is case insensitive", () => {
    expect(guessPart("WHEEL_FL")).toBe("wheels");
    expect(guessPart("fuel_tank")).toBe("energy");
    expect(guessPart("ROOF_BOX")).toBe("accessories");
  });
});

describe("guessParts", () => {
  it("puts every node into at most one part, in the model's order", () => {
    const nodes = [
      "Body",
      "Wheel_FL",
      "Wheel_FR",
      "Engine",
      "Fuel_Tank",
      "Roof_Box",
      "Mirror_L",
      "Door_Fuel_Cap",
    ];
    const guessed = guessParts(nodes);
    expect(guessed).toEqual({
      wheels: ["Wheel_FL", "Wheel_FR"],
      engine: ["Engine"],
      energy: ["Fuel_Tank", "Door_Fuel_Cap"],
      body: ["Body"],
      accessories: ["Roof_Box"],
    });
    const all = Object.values(guessed).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  it("is empty for names that say nothing", () => {
    expect(guessParts(["Cube", "Cube.001", "Sphere"])).toEqual(
      emptyVehicleModelParts(),
    );
    expect(guessParts([])).toEqual(emptyVehicleModelParts());
  });
});

describe("applyGuess", () => {
  const nodes = ["Body", "Wheel_FL", "Wheel_FR", "Engine", "Cube"];

  it("adds a guess for the nodes that have no part yet and leaves the assigned ones", () => {
    const start = parts({ engine: ["Wheel_FL"], body: ["Cube"] });
    expect(applyGuess(start, nodes)).toEqual({
      wheels: ["Wheel_FR"],
      engine: ["Wheel_FL", "Engine"],
      energy: [],
      body: ["Cube", "Body"],
      accessories: [],
    });
  });

  it("drops names the model does not have", () => {
    expect(applyGuess(parts({ body: ["Gone"] }), nodes).body).toEqual(["Body"]);
  });

  it("does not change what it is given", () => {
    const start = parts({ body: ["Cube"] });
    applyGuess(start, nodes);
    expect(start).toEqual(parts({ body: ["Cube"] }));
  });
});

describe("assignNode", () => {
  it("moves a node from one part to another", () => {
    const start = parts({ wheels: ["A", "B"], body: ["C"] });
    const next = assignNode(start, "A", "body");
    expect(next).toEqual(parts({ wheels: ["B"], body: ["C", "A"] }));
    expect(start).toEqual(parts({ wheels: ["A", "B"], body: ["C"] }));
  });

  it("takes a node out with null and puts a new one in", () => {
    const start = parts({ wheels: ["A"] });
    expect(assignNode(start, "A", null)).toEqual(parts());
    expect(assignNode(start, "Z", "engine")).toEqual(
      parts({ wheels: ["A"], engine: ["Z"] }),
    );
  });

  it("never leaves a node in two parts, also when the same part is chosen again", () => {
    const next = assignNode(parts({ wheels: ["A", "B"] }), "A", "wheels");
    expect(next.wheels).toEqual(["B", "A"]);
    expect(assignedCount(next)).toBe(2);
  });
});

describe("sanitizeParts", () => {
  it("drops unknown names and doubles", () => {
    expect(
      sanitizeParts(
        parts({ wheels: ["A", "X"], engine: ["A", "B"], body: ["B", "C"] }),
        ["A", "B", "C"],
      ),
    ).toEqual(parts({ wheels: ["A"], engine: ["B"], body: ["C"] }));
  });

  it("answers an empty map for nothing", () => {
    expect(sanitizeParts(null, ["A"])).toEqual(parts());
    expect(sanitizeParts(undefined, [])).toEqual(parts());
  });
});

describe("reading a map", () => {
  const map = parts({ wheels: ["A", "B"], accessories: ["C"] });

  it("finds the part of a node", () => {
    expect(partOfNode(map, "B")).toBe("wheels");
    expect(partOfNode(map, "C")).toBe("accessories");
    expect(partOfNode(map, "Z")).toBeNull();
  });

  it("counts", () => {
    expect(partCounts(map)).toEqual({
      wheels: 2,
      engine: 0,
      energy: 0,
      body: 0,
      accessories: 1,
    });
    expect(assignedCount(map)).toBe(3);
  });

  it("lists the nodes without a part in the model's order", () => {
    expect(unassignedNodes(map, ["D", "A", "C", "E"])).toEqual(["D", "E"]);
  });

  it("compares maps by what is in each part, not by order", () => {
    expect(
      samePartMap(map, parts({ wheels: ["B", "A"], accessories: ["C"] })),
    ).toBe(true);
    expect(samePartMap(map, parts({ wheels: ["A"], accessories: ["C"] }))).toBe(
      false,
    );
    expect(samePartMap(map, parts({ wheels: ["A", "B"], energy: ["C"] }))).toBe(
      false,
    );
  });
});
