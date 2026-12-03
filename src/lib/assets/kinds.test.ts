import { describe, expect, it } from "vitest";
import { ASSET_KINDS } from "#lib/api/enums.ts";
import { INVENTORY_KINDS, kindLabels } from "./kinds";

describe("the kinds of the inventory", () => {
  it("leave out the vehicles, which have the Garage, and the plants, which have theirs", () => {
    expect([...INVENTORY_KINDS]).toEqual(["device", "fixture", "other"]);
  });

  it("are kinds that exist and have a label", () => {
    for (const kind of INVENTORY_KINDS) {
      expect(ASSET_KINDS).toContain(kind);
      expect(kindLabels[kind]()).not.toBe("");
    }
  });

  it("together with the vehicle and the plant cover every kind", () => {
    expect(new Set([...INVENTORY_KINDS, "vehicle", "plant"])).toEqual(
      new Set(ASSET_KINDS),
    );
  });
});
