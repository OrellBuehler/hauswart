import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import {
  get,
  patch,
  put,
  remove,
} from "#lib/server/api/handlers/vehicleModels.ts";

export const GET = bind(endpoints.vehicleModelGet, get);
export const PUT = bind(endpoints.vehicleModelPut, put);
export const PATCH = bind(endpoints.vehicleModelPatch, patch);
export const DELETE = bind(endpoints.vehicleModelDelete, remove);
