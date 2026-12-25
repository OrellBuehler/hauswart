import type { FloorPlanObjectKind } from "#lib/api/enums.ts";
import type { FloorPlanRoom } from "#lib/api/schemas/floor-plans.ts";
import { formatNumber } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import { sizeAsSeen } from "./drawing.ts";

export const objectKindLabels: Record<FloorPlanObjectKind, () => string> = {
  refrigerator: () => m.floorplan_object_refrigerator(),
  stove: () => m.floorplan_object_stove(),
  oven: () => m.floorplan_object_oven(),
  dishwasher: () => m.floorplan_object_dishwasher(),
  washer_dryer: () => m.floorplan_object_washer_dryer(),
  television: () => m.floorplan_object_television(),
  fireplace: () => m.floorplan_object_fireplace(),
  toilet: () => m.floorplan_object_toilet(),
  bathtub: () => m.floorplan_object_bathtub(),
  sink: () => m.floorplan_object_sink(),
  storage: () => m.floorplan_object_storage(),
  bed: () => m.floorplan_object_bed(),
  table: () => m.floorplan_object_table(),
  sofa: () => m.floorplan_object_sofa(),
  chair: () => m.floorplan_object_chair(),
  stairs: () => m.floorplan_object_stairs(),
  other: () => m.floorplan_object_other(),
};

export function shapeTitle(shape: Pick<FloorPlanRoom, "roomName">): string {
  return shape.roomName ?? m.floorplan_no_room();
}

export function areaText(sqm: number): string {
  return m.floorplan_area({ area: formatNumber(sqm) });
}

/** "3.6 × 3.2 m", as the room lies on the plan. */
export function sizeText(
  shape: Pick<FloorPlanRoom, "geometry" | "rotation">,
): string {
  const { width, depth } = sizeAsSeen(shape.geometry.floor, shape.rotation);
  return m.floorplan_size({
    width: formatNumber(width / 1000),
    depth: formatNumber(depth / 1000),
  });
}
