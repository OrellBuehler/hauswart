import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { get, remove, update } from "#lib/server/api/handlers/floorPlans.ts";

export const GET = bind(endpoints.floorPlansGet, get);
export const PATCH = bind(endpoints.floorPlansUpdate, update);
export const DELETE = bind(endpoints.floorPlansDelete, remove);
