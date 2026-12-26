import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { removeRoom, updateRoom } from "#lib/server/api/handlers/floorPlans.ts";

export const PATCH = bind(endpoints.floorPlanRoomsUpdate, updateRoom);
export const DELETE = bind(endpoints.floorPlanRoomsDelete, removeRoom);
