import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { place, unplace } from "#lib/server/api/handlers/floorPlans.ts";

export const PUT = bind(endpoints.floorPlanAssetsPlace, place);
export const DELETE = bind(endpoints.floorPlanAssetsRemove, unplace);
