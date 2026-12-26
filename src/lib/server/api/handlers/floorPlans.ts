import type { endpoints } from "#lib/api/registry.ts";
import {
  deleteFloorPlan,
  deletePlanRoom,
  getFloorPlan,
  listFloorPlans,
  placeAsset,
  saveScan,
  unplaceAsset,
  updateFloorPlan,
  updatePlanRoom,
} from "#lib/server/floor-plans/floor-plans.ts";
import type { Handler } from "../bind";
import { wireFloorPlan, wireFloorPlanAsset, wireFloorPlanRoom } from "../wire";

export const list: Handler<typeof endpoints.floorPlansList> = ({
  ctx,
  query,
}) => {
  const page = listFloorPlans(ctx, query);
  return { items: page.items.map(wireFloorPlan), nextCursor: page.nextCursor };
};

export const get: Handler<typeof endpoints.floorPlansGet> = ({ ctx, params }) =>
  wireFloorPlan(getFloorPlan(ctx, params.id));

export const scan: Handler<typeof endpoints.floorPlansSaveScan> = ({
  ctx,
  body,
}) => wireFloorPlan(saveScan(ctx, body));

export const update: Handler<typeof endpoints.floorPlansUpdate> = ({
  ctx,
  params,
  body,
}) => wireFloorPlan(updateFloorPlan(ctx, params.id, body));

export const remove: Handler<typeof endpoints.floorPlansDelete> = ({
  ctx,
  params,
}) => {
  deleteFloorPlan(ctx, params.id);
  return null;
};

export const updateRoom: Handler<typeof endpoints.floorPlanRoomsUpdate> = ({
  ctx,
  params,
  body,
}) =>
  wireFloorPlanRoom(updatePlanRoom(ctx, params.id, params.planRoomId, body));

export const removeRoom: Handler<typeof endpoints.floorPlanRoomsDelete> = ({
  ctx,
  params,
}) => {
  deletePlanRoom(ctx, params.id, params.planRoomId);
  return null;
};

export const place: Handler<typeof endpoints.floorPlanAssetsPlace> = ({
  ctx,
  params,
  body,
}) => wireFloorPlanAsset(placeAsset(ctx, params.id, body));

export const unplace: Handler<typeof endpoints.floorPlanAssetsRemove> = ({
  ctx,
  params,
}) => {
  unplaceAsset(ctx, params.id);
  return null;
};
