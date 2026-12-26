import { describe, expect, it } from "vitest";
import type { FloorPlan } from "#lib/api/schemas/floor-plans.ts";
import { shapeOfAsset, shapeOfRoom, viewOf } from "./view";

const shape = (id: string, roomId: string | null, assets: string[] = []) => ({
  id,
  roomId,
  assets: assets.map((assetId) => ({ assetId })),
});
const plans = [
  { id: "ground", rooms: [shape("s1", "kitchen", ["fridge"])] },
  { id: "upper", rooms: [shape("s2", "bath"), shape("s3", null, ["lamp"])] },
] as unknown as FloorPlan[];
const assets = [
  { id: "fridge", roomId: "kitchen" },
  { id: "boiler", roomId: "bath" },
  { id: "bike", roomId: null },
];

function view(query: { plan?: string; room?: string; asset?: string }) {
  const found = viewOf(
    plans,
    { plan: null, room: null, asset: null, ...query },
    assets,
  );
  return [found.plan?.id, found.shape?.id ?? null];
}

describe("viewOf", () => {
  it("shows the first plan without a choice or with an unknown one", () => {
    expect(view({})).toEqual(["ground", null]);
    expect(view({ plan: "gone" })).toEqual(["ground", null]);
    expect(view({ plan: "upper" })).toEqual(["upper", null]);
  });

  it("opens a shape on whatever plan it is", () => {
    expect(view({ room: "s2" })).toEqual(["upper", "s2"]);
    expect(view({ plan: "upper", room: "gone" })).toEqual(["upper", null]);
  });

  it("opens the shape a device stands in, else the one of its room", () => {
    expect(view({ asset: "fridge" })).toEqual(["ground", "s1"]);
    expect(view({ asset: "lamp" })).toEqual(["upper", "s3"]);
    expect(view({ asset: "boiler" })).toEqual(["upper", "s2"]);
    expect(view({ asset: "bike" })).toEqual(["ground", null]);
    expect(view({ asset: "bike", room: "s2" })).toEqual(["upper", "s2"]);
  });

  it("is empty without a plan", () => {
    expect(viewOf([], { plan: null, room: null, asset: null }, [])).toEqual({
      plan: null,
      shape: null,
    });
  });

  it("finds the shape of a room and of a device", () => {
    expect(shapeOfRoom(plans, "bath")?.shape.id).toBe("s2");
    expect(shapeOfRoom(plans, "cellar")).toBeNull();
    expect(shapeOfAsset(plans, "lamp")?.plan.id).toBe("upper");
    expect(shapeOfAsset(plans, "boiler")).toBeNull();
  });
});
