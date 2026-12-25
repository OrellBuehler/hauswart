import type { Asset } from "#lib/api/schemas/assets.ts";
import type { FloorPlan, FloorPlanRoom } from "#lib/api/schemas/floor-plans.ts";

export interface PlannedShape {
  plan: FloorPlan;
  shape: FloorPlanRoom;
}

function find(
  plans: readonly FloorPlan[],
  matches: (shape: FloorPlanRoom) => boolean,
): PlannedShape | null {
  for (const plan of plans) {
    const shape = plan.rooms.find(matches);
    if (shape) return { plan, shape };
  }
  return null;
}

/** The shape that stands for a room. */
export function shapeOfRoom(
  plans: readonly FloorPlan[],
  roomId: string,
): PlannedShape | null {
  return find(plans, (shape) => shape.roomId === roomId);
}

/** The shape an asset stands in. */
export function shapeOfAsset(
  plans: readonly FloorPlan[],
  assetId: string,
): PlannedShape | null {
  return find(plans, (shape) =>
    shape.assets.some((asset) => asset.assetId === assetId),
  );
}

/**
 * What the address of the plan page asks for: the shape an asset stands in (or, when it is not placed,
 * the shape of its room), else the chosen shape, else a whole plan.
 */
export function viewOf(
  plans: readonly FloorPlan[],
  query: { plan: string | null; room: string | null; asset: string | null },
  assets: readonly Pick<Asset, "id" | "roomId">[],
): { plan: FloorPlan | null; shape: FloorPlanRoom | null } {
  let found: PlannedShape | null = null;
  if (query.asset) {
    const roomId = assets.find((a) => a.id === query.asset)?.roomId;
    found =
      shapeOfAsset(plans, query.asset) ??
      (roomId ? shapeOfRoom(plans, roomId) : null);
  }
  if (!found && query.room) {
    found = find(plans, (shape) => shape.id === query.room);
  }
  if (found) return found;
  const plan = plans.find((p) => p.id === query.plan) ?? plans[0] ?? null;
  return { plan, shape: null };
}
