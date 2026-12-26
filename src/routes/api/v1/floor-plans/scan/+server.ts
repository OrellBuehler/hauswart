import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { scan } from "#lib/server/api/handlers/floorPlans.ts";

export const POST = bind(endpoints.floorPlansSaveScan, scan);
